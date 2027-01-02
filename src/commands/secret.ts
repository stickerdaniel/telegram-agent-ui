import { spawn } from 'node:child_process';
import { extname } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { WAIT_SECONDS } from '../chat/create.ts';
import { isGroup } from '../core/people.ts';
import { parseSecretSpec } from '../secret/form.ts';
import { askHold, holdRoot, type Standing } from '../secret/hold.ts';
import { SECRET_FORMAT } from '../secret/host.ts';
import { type HoldJob, parseResult, TAKEN } from '../secret/job.ts';
import { NO_SECRET } from '../secret/run.ts';
import { KEY_NAMES } from './config.ts';
import { done, Failed, failed, type Result } from './result.ts';
import { type Context, openSession } from './session.ts';

const here = fileURLToPath(import.meta.url);
const HOLDER = fileURLToPath(new URL(`../secret/holder${extname(here)}`, import.meta.url));
const WITHOUT_MEMORY_DUMP = 'ulimit -c 0 && exec "$0" "$@"';

function rootOf(context: Context): string {
	if (context.env.TELEGRAM_AGENT_UI_FAKE) throw new Failed({ error: 'usage', message: 'fake mode holds no secret' });
	const place = holdRoot(context.env);
	if (!place.ok) throw new Failed({ error: 'refused', code: 'no-holder', message: place.reason });
	return place.root;
}

async function requireRelay(context: Context): Promise<void> {
	const session = await openSession(context);
	if (isGroup(session.config.chat)) throw new Failed({ error: 'refused', code: 'shape', message: 'a form opens only in a private chat, and the chat in the config is a group. Nothing was sent' });
	const refuse = (reason: string) => new Failed({ error: 'no-view-host', message: `${reason}. Nothing was sent` });
	if (session.config.views.origin === undefined) throw refuse('a form opens from the view host, and none is deployed: a person runs telegram-agent-ui view deploy');
	if (!session.views) throw refuse(`the upload key ${KEY_NAMES.upload} of the view host is missing: a person runs telegram-agent-ui view deploy`);
	const version = await session.views.version().catch(() => undefined);
	if (!version) throw refuse('the view host gave no answer about its formats');
	if (version.kind === 'refused') throw refuse(`the view host refused to name its formats: ${version.reason}`);
	if (!version.formats.includes(SECRET_FORMAT)) throw refuse('the view host takes no secrets: a person runs telegram-agent-ui view deploy');
}

function startHolder(job: HoldJob, context: Context): Promise<Result> {
	return new Promise((resolve) => {
		const child = spawn('/bin/sh', ['-c', WITHOUT_MEMORY_DUMP, process.execPath, HOLDER], { env: context.env, ...(context.cwd !== undefined ? { cwd: context.cwd } : {}), detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
		const cancel = () => void child.stdin.end();
		const settle = (result: Result) => {
			context.signal.removeEventListener('abort', cancel);
			child.stdin.end();
			child.stdout.destroy();
			child.unref();
			resolve(result);
		};
		const lost = () => settle(failed({ error: 'uncertain', message: 'the process that holds the values ended early: a message with a dead form may be in the chat. Ask again' }));
		child.on('error', lost);
		child.on('close', lost);
		child.stdin.on('error', () => {});
		child.stdin.write(`${JSON.stringify(job)}\n`);
		createInterface({ input: child.stdout.setEncoding('utf8') }).on('line', (line) => {
			const result = parseResult(line);
			if (!result) return lost();
			if (!result.ok) return settle(result);
			if (context.signal.aborted) return;
			child.stdin.write(`${TAKEN}\n`, () => settle(result));
		});
		context.signal.addEventListener('abort', cancel, { once: true });
		if (context.signal.aborted) cancel();
	});
}

export async function secretAsk(input: Omit<HoldJob, 'spec'> & { spec: string }, context: Context): Promise<Result> {
	rootOf(context);
	let given: unknown;
	try {
		given = JSON.parse(input.spec);
	} catch {
		return failed({ error: 'refused', code: 'shape', message: 'the spec is no JSON' });
	}
	const parsed = parseSecretSpec(given);
	if (!parsed.ok) return failed({ error: 'refused', code: 'shape', message: `the spec is refused: ${parsed.reason}` });
	if (typeof WebSocket === 'undefined') return failed({ error: 'refused', code: 'no-holder', message: `secret ask needs Node 22 or newer, and this is Node ${process.versions.node}` });
	await requireRelay(context);
	return startHolder({ ...input, spec: parsed.spec }, context);
}

async function standingOf(id: string, act: 'wait' | 'forget', context: Context, patience?: number): Promise<Standing> {
	const root = rootOf(context);
	const asked = await askHold(root, id, act, patience === undefined ? undefined : { patience, signal: context.signal }).catch((error: unknown) => {
		throw new Failed({ error: 'refused', code: 'busy', message: error instanceof Error ? error.message : 'the process that holds this secret cannot be asked' });
	});
	if (!asked) throw new Failed({ error: 'refused', code: 'unknown-secret', message: NO_SECRET });
	return asked.standing;
}

export async function secretWait(id: string, seconds: number | undefined, context: Context): Promise<Result> {
	const patience = Math.min(Math.max(seconds ?? WAIT_SECONDS.default, 0), WAIT_SECONDS.most) * 1_000;
	const standing = await standingOf(id, 'wait', context, patience);
	if (standing.status === 'expired') return failed({ error: 'refused', code: 'expired', message: 'the form expired, and nothing was received. Ask again' });
	if (standing.status === 'cancelled') return failed({ error: 'refused', code: 'cancelled', message: 'the form was cancelled, and nothing was received' });
	return done({ ...standing });
}

export async function secretForget(id: string, context: Context): Promise<Result> {
	return done({ ...(await standingOf(id, 'forget', context)) });
}
