import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../commands/config.ts';
import { WRANGLER_VERSION, wranglerConfig } from '../commands/deploy.ts';
import { BOT, MEDIA_KEY, UPLOAD_KEY, USER } from '../view/fixtures.ts';
import type { SecretSpec } from './form.ts';
import { decode, encode, SEAL_SCRIPT } from './seal.ts';

export const SPEC: SecretSpec = {
	title: 'GitHub password',
	reason: 'To rename the CI runner',
	asker: 'CI runners',
	fields: [
		{ name: 'password', label: 'Password', secret: true },
		{ name: 'code', label: '2FA code', optional: true, numeric: true },
	],
	minutes: 120,
};

type Seal = (form: { r: string; id: string; key: string }, text: string) => Promise<string>;

async function loadSeal(): Promise<Seal> {
	const dir = mkdtempSync(join(tmpdir(), 'tau-seal-'));
	try {
		writeFileSync(join(dir, 'seal.mjs'), SEAL_SCRIPT);
		return ((await import(join(dir, 'seal.mjs'))) as { seal: Seal }).seal;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
const seal = await loadSeal();

export const newSid = () => encode(crypto.getRandomValues(new Uint8Array(16)));

export function pageOf(r: string) {
	const request = JSON.parse(new TextDecoder().decode(decode(r))) as SecretSpec & { id: string; exp: number; key: string };
	const sealText = (text: string) => seal({ r, id: request.id, key: request.key }, text);
	return { r, request, sealText, sealed: (values: unknown) => sealText(JSON.stringify(values)) };
}

export async function until<T>(read: () => T | undefined | false, ms: number, what: string): Promise<T> {
	for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) {
		const value = read();
		if (value) return value;
	}
	throw new Error(`${what} did not happen within ${ms} ms`);
}

const CONFIG: Config = { v: 1, bot: { id: Number(BOT), username: 'probe_bot' }, chat: USER, users: [USER], labels: {}, publishRoots: [], views: {} };

export function viewWorker(publicKey: string) {
	const dir = mkdtempSync(join(tmpdir(), 'tau-worker-'));
	const persist = join(dir, 'persist');
	let upstream = 0;
	const front = createServer((down) => {
		if (!upstream) return void down.destroy();
		const up = connect(upstream, '127.0.0.1');
		down.on('error', () => up.destroy()).pipe(up);
		up.on('error', () => down.destroy()).pipe(down);
	});
	let child: ChildProcess | undefined;
	let log = '';

	async function start(options: { relay?: boolean } = {}): Promise<void> {
		if (!front.listening) await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve));
		const toml = await wranglerConfig(CONFIG, { kv: '0'.repeat(32) });
		const config = join(dir, 'wrangler.toml');
		writeFileSync(config, options.relay === false ? toml.replace(/\[\[durable_objects[\s\S]*?(?=\[vars\])/, '') : toml);
		const [command = 'npx', ...prefix] = process.env.TELEGRAM_AGENT_UI_WRANGLER ? [process.env.TELEGRAM_AGENT_UI_WRANGLER] : ['npx', '--yes', `wrangler@${WRANGLER_VERSION}`];
		const vars = { UPLOAD_KEY, MEDIA_KEY, PUBLIC_KEY: publicKey };
		const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CLOUDFLARE_')));
		const started = spawn(command, [...prefix, 'dev', '--config', config, '--ip', '127.0.0.1', '--port', '0', '--inspector-port', '0', '--persist-to', persist, ...Object.entries(vars).flatMap(([name, value]) => ['--var', `${name}:${value}`])], {
			cwd: dir,
			env: { ...env, CI: '1', FORCE_COLOR: '0', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(dir, 'logs') },
			detached: true,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		child = started;
		const before = log.length;
		started.once('exit', (code, signal) => {
			if (child === started) console.error(`wrangler dev ended by itself (${signal ?? code}):\n${log.slice(-2_000)}`);
		});
		for (const stream of [started.stdout, started.stderr]) stream.setEncoding('utf8').on('data', (chunk: string) => void (log += chunk));
		for (const end = Date.now() + 120_000; ; await Bun.sleep(200)) {
			upstream = Number(/Ready on http:\/\/127\.0\.0\.1:(\d+)\s/.exec(log.slice(before))?.[1] ?? 0);
			if (upstream && (await fetch(`${worker.origin}/api/version`).then((response) => response.ok, () => false))) return;
			if (Date.now() > end || started.exitCode !== null) throw new Error(`wrangler dev did not start:\n${log}`);
		}
	}

	async function stop(): Promise<void> {
		const running = child;
		child = undefined;
		upstream = 0;
		if (!running?.pid || running.exitCode !== null) return;
		const gone = new Promise((resolve) => running.once('exit', resolve));
		process.kill(-running.pid, 'SIGKILL');
		await gone;
	}

	const worker = {
		start,
		stop,
		get origin() {
			return `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
		},
		log: () => log,
		stored: () => filesIn(persist),
		remove() {
			front.close();
			rmSync(dir, { recursive: true, force: true });
		},
	};
	return worker;
}

export const filesIn = (dir: string): Buffer[] =>
	(existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }) : []).flatMap((entry) => [Buffer.from(entry.name), ...(entry.isFile() ? [readFileSync(join(entry.parentPath, entry.name))] : [])]);

export function holds(everywhere: Buffer, bytes: Buffer): boolean {
	const texts = (['hex', 'base64', 'base64url'] as const).map((encoding) => Buffer.from(bytes.toString(encoding).replaceAll('=', '')));
	return [bytes, ...texts].some((form) => everywhere.includes(form));
}
