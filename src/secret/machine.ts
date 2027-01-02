import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Config, paths, writeConfig, writeSecrets } from '../commands/config.ts';
import { KEY_NAMES } from '../commands/deploy.ts';
import { isRecord } from '../core/check.ts';
import { fakeBotApi, TOKEN } from '../telegram/fake-server.ts';
import { ORIGIN, UPLOAD_KEY, USER } from '../view/fixtures.ts';
import { filesIn, pageOf, SPEC, until } from './fixtures.ts';

const NODE = process.env.SECRET_NODE;
export const RUNTIME = NODE ?? process.execPath;
export const NODE_MAJOR = NODE ? Number(/^v(\d+)/.exec(spawnSync(NODE, ['--version'], { encoding: 'utf8' }).stdout)?.[1]) : undefined;
const BIN = NODE ? join(import.meta.dir, '..', '..', 'dist', 'cli', 'bin.js') : join(import.meta.dir, '..', 'cli', 'bin.ts');
const PROBE = join(import.meta.dir, 'probe.ts');
const CONFIG: Config = { v: 1, bot: { id: 222, username: 'probe_bot' }, chat: USER, users: [USER], labels: {}, publishRoots: [], views: { origin: ORIGIN } };

type Frame = { type: string; sid: string };

export function fakeRelay(options: { formats?: unknown[] } = {}) {
	const frames: Frame[] = [];
	const protocols: string[] = [];
	const registered: unknown[] = [];
	const on = { received: (_nth: number): 'confirm' | 'silent' | 'cut' => 'confirm' };
	let socket: Bun.ServerWebSocket<undefined> | undefined;
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		async fetch(request, self) {
			const { pathname } = new URL(request.url);
			if (pathname === '/api/version') return Response.json({ version: '0', formats: options.formats ?? [1, 'answers', 'roles', 'secret'] });
			if (pathname === '/api/answers') return Response.json({ choices: [] });
			if (pathname === '/secret/open') {
				registered.push({ authorization: request.headers.get('Authorization'), body: await request.json() });
				return Response.json({ open: true });
			}
			if (pathname !== '/secret/hold') return new Response('no such route', { status: 404 });
			protocols.push(request.headers.get('Sec-WebSocket-Protocol') ?? '');
			return self.upgrade(request, { headers: { 'Sec-WebSocket-Protocol': 'telegram-agent-ui.secret' } }) ? undefined : new Response('no socket', { status: 400 });
		},
		websocket: {
			open: (opened) => void (socket = opened),
			close(closed) {
				if (socket === closed) socket = undefined;
			},
			message(from, message) {
				if (message === 'ping') return void from.send('pong');
				const frame = JSON.parse(String(message)) as Frame;
				frames.push(frame);
				if (frame.type !== 'received') return;
				const next = on.received(frames.filter((each) => each.type === 'received').length);
				if (next === 'confirm') from.send(JSON.stringify({ type: 'confirmed', sid: frame.sid }));
				if (next === 'cut') from.terminate();
			},
		},
	});
	return {
		origin: `http://127.0.0.1:${server.port}`,
		frames,
		protocols,
		registered,
		on,
		left: () => until(() => !socket, 15_000, 'the end of the connection to the relay'),
		submit: (sid: string, sealed: string) => socket?.send(JSON.stringify({ type: 'submission', sid, sealed })),
		stop: () => void server.stop(true),
	};
}

const zombie = (pid: number) => process.platform === 'linux' && /\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));

export const alive = (pid: number) => {
	try {
		return process.kill(pid, 0) && !zombie(pid);
	} catch {
		return false;
	}
};

export type Ran = { code: number; out: string; err: string };
export const parsed = ({ code, out }: Ran): Record<string, unknown> => ({ exit: code, ...(out ? (JSON.parse(out) as object) : {}) });

export async function machine(origin: string, options: { env?: Record<string, string>; chat?: number } = {}) {
	const server = fakeBotApi();
	const root = mkdtempSync(join(tmpdir(), 'tau-secret-'));
	const runtime = mkdtempSync(join(tmpdir(), 'ts-'));
	const probe = join(root, 'probe');
	const [work, home, temp] = ['work', 'home', 'temp'].map((name) => join(root, name)) as [string, string, string];
	for (const dir of [probe, work, home, temp]) mkdirSync(dir);
	writeFileSync(join(probe, 'origin.json'), JSON.stringify({ from: ORIGIN, to: origin }));
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? '/usr/bin:/bin',
		HOME: home,
		XDG_CONFIG_HOME: join(home, 'config'),
		XDG_DATA_HOME: join(home, 'data'),
		XDG_RUNTIME_DIR: runtime,
		TMPDIR: temp,
		BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
		SECRET_PROBE: probe,
		...(NODE_MAJOR === undefined ? { BUN_OPTIONS: `--preload=${PROBE}` } : NODE_MAJOR >= 22 ? { NODE_OPTIONS: `--import=${PROBE}`, NODE_NO_WARNINGS: '1' } : {}),
		...options.env,
	};
	await writeConfig(env, { ...CONFIG, ...(options.chat !== undefined ? { chat: options.chat } : {}), apiUrl: server.url }, TOKEN);
	await writeSecrets(env, { [KEY_NAMES.upload]: UPLOAD_KEY });
	const outputs: string[] = [];
	const lists: string[] = [];
	const read = (name: string) => (existsSync(join(probe, name)) ? readFileSync(join(probe, name), 'utf8') : '');
	const holder = () => Number(read('pid'));

	function start(args: string[], given: { env?: Record<string, string>; setup?: string; reader?: string; shown?: (out: string) => string } = {}) {
		const own = [RUNTIME, BIN, ...args];
		const script = given.reader !== undefined ? `"$@" | ${given.reader}` : given.setup !== undefined ? `${given.setup}; exec "$@"` : undefined;
		const child = Bun.spawn(script !== undefined ? ['bash', '-o', 'pipefail', '-c', script, 'cli', ...own] : own, { cwd: work, env: { ...env, ...given.env }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
		const result = (async (): Promise<Ran> => {
			const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
			outputs.push(given.shown ? given.shown(out) : out, err);
			return { code, out, err };
		})();
		return { child, result };
	}
	const secret = (...args: string[]) => start(['secret', ...args]).result;

	return {
		server,
		work,
		env,
		probe,
		start,
		secret,
		holder,
		outputs,
		lists,
		store: paths(env).store(222),
		privateKey: () => read('key'),
		list: () => void lists.push(process.platform === 'linux' ? readFileSync(`/proc/${holder()}/cmdline`, 'utf8') : spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(holder())], { encoding: 'utf8' }).stdout),
		holding() {
			const socket = read('socket');
			if (!socket) throw new Error('the holder opened no socket');
			return existsSync(socket);
		},
		heardWait: () => until(() => read('waited'), 15_000, 'the wait at the holder'),
		ahead: (ms: number) => writeFileSync(join(probe, 'ahead'), String(ms)),
		files: () => [home, work, temp, runtime].flatMap(filesIn),
		ask(spec: unknown = SPEC, args: string[] = [], setup?: string) {
			writeFileSync(join(work, 'spec.json'), JSON.stringify(spec));
			return start(['secret', 'ask', ...args, 'spec.json'], { ...(setup !== undefined ? { setup } : {}), shown: (out) => out.replace(/"id":"[\w-]+"/, '') });
		},
		async form() {
			const sent = await server.waitFor('sendRichMessage', () => true, 30_000);
			const url = buttonOf(sent.payload);
			return { url, ...pageOf(new URL(url).searchParams.get('r') ?? '') };
		},
		edited: async () => (await server.waitFor('editMessageText', () => true, 15_000)).payload,
		gone: () => until(() => !alive(holder()), 15_000, 'the end of the holder'),
		stop() {
			if (holder() && alive(holder())) process.kill(holder(), 'SIGKILL');
			server.stop();
			for (const dir of [root, runtime]) rmSync(dir, { recursive: true, force: true });
		},
	};
}
export type Machine = Awaited<ReturnType<typeof machine>>;

export function buttonOf(payload: Record<string, unknown>): string {
	const markup = payload.reply_markup;
	const rows: unknown[] = isRecord(markup) && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard.flat() : [];
	const [button] = rows;
	if (!isRecord(button) || !isRecord(button.web_app) || typeof button.web_app.url !== 'string') throw new Error('the message has no button that opens a form');
	return button.web_app.url;
}

export const textOf = (payload: Record<string, unknown>) => JSON.stringify(payload.rich_message);
