import { spawn, spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { parseArgs } from 'node:util';
import { deferred } from './deferred.ts';
import { askHold, holdRoot } from './hold.ts';
import { masker } from './mask.ts';

type Env = Readonly<Record<string, string | undefined>>;

export const RUN_USAGE = 'secret run <id> [--env <NAME=field>]... [--stdin <field>] -- <command...>';
export const NO_SECRET = 'no secret of this id is held: it expired, was forgotten or never existed. Ask again';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const BINDING = /^([A-Za-z_]\w*)=(\w+)$/;

function inForeground(): boolean {
	const { stdout } = spawnSync('/bin/ps', ['-o', 'pgid=,tpgid=', '-p', String(process.pid)], { encoding: 'utf8' });
	const [group, foreground] = (stdout ?? '').trim().split(/\s+/);
	return foreground !== undefined && group === foreground;
}

async function runMasked(argv: string[], options: { env: Env; input: string | undefined; values: string[] }): Promise<number> {
	const [program = '', ...args] = argv;
	const ended = deferred<{ code: number | null; signal: NodeJS.Signals | null } | { error: Error }>();
	let broken = false;
	const forward = (signal: NodeJS.Signals) => {
		if (signal !== 'SIGINT' || !inForeground()) child.kill(signal);
	};
	for (const signal of SIGNALS) process.on(signal, forward);
	const child = spawn(program, args, { env: options.env, stdio: [options.input === undefined ? 'inherit' : 'pipe', 'pipe', 'pipe'] });
	async function pump(source: NodeJS.ReadableStream | null, target: NodeJS.WriteStream): Promise<void> {
		if (!source) return;
		const mask = masker(options.values);
		const write = (bytes: Buffer) => new Promise<void>((resolve, reject) => (bytes.length === 0 ? resolve() : void target.write(bytes, (error) => (error ? reject(error) : resolve()))));
		target.on('error', () => {});
		try {
			for await (const chunk of source) await write(mask.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
			await write(mask.end());
		} catch {
			broken = true;
			child.kill('SIGPIPE');
		}
	}
	child.on('error', (error) => ended.resolve({ error }));
	child.on('exit', (code, signal) => ended.resolve({ code, signal }));
	child.stdin?.on('error', () => {});
	child.stdin?.end(options.input);
	const pumps = [pump(child.stdout, process.stdout), pump(child.stderr, process.stderr)];
	const end = await ended.promise;
	for (const signal of SIGNALS) process.off(signal, forward);
	if ('error' in end) return 'code' in end.error && end.error.code === 'ENOENT' ? 127 : 126;
	await Promise.all(pumps);
	const signal = end.signal ?? (broken ? 'SIGPIPE' : undefined);
	return signal ? 128 + constants.signals[signal] : (end.code ?? 1);
}

type Request = { id: string; env: [name: string, field: string][]; stdin: string | undefined; command: string[] };

function parseRun(args: readonly string[]): Request | undefined {
	const border = args.indexOf('--');
	const [id, ...options] = args.slice(0, border === -1 ? 0 : border);
	const command = args.slice(border + 1);
	if (id === undefined || command.length === 0) return undefined;
	try {
		const { values } = parseArgs({ args: options, options: { env: { type: 'string', multiple: true }, stdin: { type: 'string' } } });
		const env = (values.env ?? []).map((binding): [string, string] => {
			const [, name, field] = BINDING.exec(binding) ?? [];
			if (name === undefined || field === undefined) throw new Error('no binding');
			return [name, field];
		});
		return env.length > 0 || values.stdin !== undefined ? { id, env, stdin: values.stdin, command } : undefined;
	} catch {
		return undefined;
	}
}

export async function secretRun(args: readonly string[], env: Env): Promise<number> {
	const refuse = (message: string, code = 1) => {
		process.stderr.write(`telegram-agent-ui: ${message}\n`);
		return code;
	};
	const request = parseRun(args);
	if (!request) return refuse(`usage: telegram-agent-ui ${RUN_USAGE}`, 2);
	if (env.TELEGRAM_AGENT_UI_FAKE) return refuse('fake mode holds no secret', 2);
	const place = holdRoot(env);
	if (!place.ok) return refuse(place.reason);
	let asked: Awaited<ReturnType<typeof askHold>>;
	try {
		asked = await askHold(place.root, request.id, 'run');
	} catch (error) {
		return refuse(error instanceof Error ? error.message : 'the process that holds this secret cannot be asked');
	}
	if (!asked) return refuse(NO_SECRET);
	const { standing, release } = asked;
	if (standing.status === 'busy') return refuse('busy: another command uses this secret, run this one after it');
	if (standing.status !== 'received' || !standing.values) return refuse('the user has not sent this secret yet: run secret wait');
	const { values } = standing;
	const used = [...request.env.map(([, field]) => field), ...(request.stdin !== undefined ? [request.stdin] : [])];
	const missing = used.find((field) => !Object.hasOwn(values, field));
	if (missing !== undefined) return refuse(`the form brought no "${missing}", only: ${Object.keys(values).join(', ')}`);
	const unfit = request.env.find(([, field]) => values[field]?.includes('\0'));
	if (unfit) return refuse(`the value of ${unfit[1]} holds a NUL character, which no environment variable takes: use --stdin ${unfit[1]}`);
	const added = Object.fromEntries(request.env.map(([name, field]) => [name, values[field]]));
	const code = await runMasked(request.command, { env: { ...env, ...added }, input: request.stdin === undefined ? undefined : values[request.stdin], values: Object.values(values) });
	await release();
	return code;
}
