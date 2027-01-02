import { spawnSync } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { arrayOf, isNat, isRecord, isString, oneOf } from '../core/check.ts';
import { deferred } from './deferred.ts';
import type { SecretValues } from './form.ts';
import { encode } from './seal.ts';

const REQUEST_LENGTH = 1_000;
const ANSWER_WINDOW = 5_000;
const SHORTEST_WAIT = 500;
const LAST_WORDS = 100;
const SOCKET_PATH_BYTES = 103;
const FOLDER = 'telegram-agent-ui';

export type Unanswered = { status: 'expired' | 'cancelled' };
export type Standing = { status: 'waiting' } | { status: 'busy' } | Unanswered | { status: 'received'; fields: string[]; expiresAt: number; values?: SecretValues };
type Act = 'run' | 'wait' | 'forget';

const isAct = oneOf('run', 'wait', 'forget');
const isValues = (value: unknown): value is SecretValues => isRecord(value) && Object.values(value).every(isString);

function parsed(line: string): unknown {
	try {
		return JSON.parse(line);
	} catch {
		return undefined;
	}
}

function parseStanding(line: string): Standing | undefined {
	const value = parsed(line);
	if (!isRecord(value)) return undefined;
	const { status, fields, expiresAt, values } = value;
	if (oneOf('waiting', 'busy', 'expired', 'cancelled')(status)) return { status };
	if (status !== 'received' || !arrayOf(isString)(fields) || !isNat(expiresAt)) return undefined;
	return { status, fields, expiresAt, ...(isValues(values) ? { values } : {}) };
}

function baseOf(env: Readonly<Record<string, string | undefined>>): { path: string } | { reason: string } {
	if (process.platform === 'darwin') {
		const { status, stdout } = spawnSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' });
		const path = status === 0 ? stdout.trim() : '';
		return isAbsolute(path) ? { path } : { reason: 'getconf DARWIN_USER_TEMP_DIR named no directory' };
	}
	if (process.platform !== 'linux') return { reason: `secrets need macOS or Linux, and this is ${process.platform}` };
	const path = env.XDG_RUNTIME_DIR ?? '';
	return isAbsolute(path) ? { path } : { reason: 'secrets need XDG_RUNTIME_DIR, the runtime directory of a login session, and it is not set' };
}

export function holdRoot(env: Readonly<Record<string, string | undefined>>): { ok: true; root: string } | { ok: false; reason: string } {
	const base = baseOf(env);
	if ('reason' in base) return { ok: false, reason: base.reason };
	const root = join(base.path, FOLDER);
	if (Buffer.byteLength(socketPath(root, '')) > SOCKET_PATH_BYTES) return { ok: false, reason: `the directory ${root} makes a socket path of more than ${SOCKET_PATH_BYTES} bytes` };
	try {
		mkdirSync(root, { recursive: true, mode: 0o700 });
		const found = lstatSync(root);
		if (!found.isDirectory() || found.uid !== process.getuid?.()) return { ok: false, reason: `${root} is no directory of this user` };
		chmodSync(root, 0o700);
	} catch (error) {
		return { ok: false, reason: `the directory ${root} cannot be made: ${error instanceof Error && 'code' in error ? String(error.code) : 'unknown'}` };
	}
	return { ok: true, root };
}

const hash = (id: string) => createHash('sha256').update(id).digest();
const socketPath = (root: string, id: string) => join(root, `${hash(id).toString('base64url').slice(0, 22)}.sock`);
const lineOf = (standing: Standing) => `${JSON.stringify(standing)}\n`;

export type Hold = {
	id: string;
	forgotten: AbortSignal;
	ended: Promise<undefined>;
	keep(values: SecretValues, until: number): boolean;
	end(standing: Unanswered): void;
	close(): void;
};

export async function openHold(root: string): Promise<Hold> {
	const id = encode(crypto.getRandomValues(new Uint8Array(16)));
	const path = socketPath(root, id);
	const ended = deferred<undefined>();
	const forgotten = new AbortController();
	const waiting = new Set<Socket>();
	let running: Socket | undefined;
	let held: { values: SecretValues; until: number } | undefined;
	let over = false;

	function close(): void {
		if (over) return;
		over = true;
		held = undefined;
		clearInterval(beat);
		for (const socket of waiting) socket.destroy();
		running?.destroy();
		rmSync(path, { force: true });
		server.close();
		setTimeout(() => ended.resolve(undefined), LAST_WORDS);
	}
	function expire(): void {
		if (held && Date.now() >= held.until) close();
	}
	function release(standing: Standing): void {
		for (const socket of waiting) socket.end(lineOf(standing));
		waiting.clear();
	}
	const received = ({ values, until }: NonNullable<typeof held>): Extract<Standing, { status: 'received' }> => ({ status: 'received', fields: Object.keys(values), expiresAt: until });

	function run(socket: Socket): void {
		if (!held) return void socket.end(lineOf({ status: 'waiting' }));
		if (running) return void socket.end(lineOf({ status: 'busy' }));
		running = socket;
		socket.setTimeout(0);
		const free = () => {
			if (running === socket) running = undefined;
		};
		socket.on('end', free);
		socket.on('close', free);
		socket.write(lineOf({ ...received(held), values: held.values }));
	}
	function wait(socket: Socket): void {
		if (held) return void socket.end(lineOf(received(held)));
		socket.setTimeout(0);
		waiting.add(socket);
		socket.on('close', () => waiting.delete(socket));
	}
	function serve(socket: Socket, line: string): void {
		const request = parsed(line);
		expire();
		if (over || !isRecord(request) || !isString(request.id) || !isAct(request.act) || !timingSafeEqual(hash(request.id), hash(id))) return void socket.destroy();
		if (request.act === 'run') return run(socket);
		if (request.act === 'wait') return wait(socket);
		socket.end(lineOf({ status: 'cancelled' }));
		forgotten.abort();
		if (held) close();
	}

	const server = createServer((socket) => {
		let text = '';
		let asked = false;
		socket.setEncoding('utf8');
		socket.setTimeout(ANSWER_WINDOW, () => socket.destroy());
		socket.on('error', () => {});
		socket.on('data', (chunk) => {
			if (asked) return;
			text += String(chunk);
			if (text.length > REQUEST_LENGTH) return void socket.destroy();
			if (!text.includes('\n')) return;
			asked = true;
			serve(socket, text);
		});
	});
	const beat = setInterval(expire, 1_000);
	try {
		await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
		chmodSync(path, 0o600);
	} catch (error) {
		close();
		throw error;
	}
	return {
		id,
		forgotten: forgotten.signal,
		ended: ended.promise,
		keep(values, until) {
			if (over || forgotten.signal.aborted) {
				close();
				return false;
			}
			held = { values, until };
			release(received(held));
			return true;
		},
		end(standing) {
			release(standing);
			close();
		},
		close,
	};
}

export type Asked = { standing: Standing; release(): Promise<void> };

export function askHold(root: string, id: string, act: Act, wait?: { patience: number; signal: AbortSignal }): Promise<Asked | undefined> {
	return new Promise((resolve, reject) => {
		let text = '';
		const path = socketPath(root, id);
		const socket = connect(path);
		const settle = (standing: Standing | undefined) => {
			clearTimeout(timer);
			if (!standing) return resolve(undefined);
			if (act !== 'run' || standing.status !== 'received') socket.destroy();
			resolve({
				standing,
				release: () =>
					new Promise((released) => {
						if (socket.destroyed) return released();
						socket.setTimeout(ANSWER_WINDOW, () => socket.destroy());
						socket.on('close', () => released());
						socket.end();
					}),
			});
		};
		let timer = setTimeout(() => {
			socket.destroy();
			reject(new Error('the process that holds this secret does not answer'));
		}, ANSWER_WINDOW);
		socket.setEncoding('utf8');
		socket.on('connect', () => {
			socket.write(`${JSON.stringify({ id, act })}\n`);
			if (!wait) return;
			const stop = () => settle({ status: 'waiting' });
			clearTimeout(timer);
			timer = setTimeout(stop, Math.max(wait.patience, SHORTEST_WAIT));
			if (wait.signal.aborted) return stop();
			wait.signal.addEventListener('abort', stop, { once: true });
		});
		socket.on('data', (chunk) => {
			text += String(chunk);
			if (text.includes('\n')) settle(parseStanding(text));
		});
		socket.on('error', (error) => {
			const code = 'code' in error ? error.code : undefined;
			if (code === 'ECONNREFUSED') rmSync(path, { force: true });
			if (oneOf('ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE')(code)) return settle(undefined);
			clearTimeout(timer);
			reject(new Error(`the process that holds this secret cannot be asked: ${String(code)}`));
		});
		socket.on('close', () => settle(undefined));
	});
}
