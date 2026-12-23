import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createChat } from '../chat/create.ts';
import { type Config, paths, writeConfig } from '../commands/config.ts';
import { isRecord, isString } from '../core/check.ts';
import { parseQuestion } from '../core/parse.ts';
import { reduce } from '../core/reduce.ts';
import { defaultLabels } from '../core/types.ts';
import { fileStore } from '../store/file.ts';
import { fetchCall } from '../telegram/fetch.ts';
import { type FakeBotApi, fakeBotApi, GROUP, TOKEN } from '../telegram/fake-server.ts';

setDefaultTimeout(240_000);

const BIN = join(import.meta.dir, 'bin.ts');
const FAST = join(import.meta.dir, 'fast-clock.ts');
const FACTS = join(import.meta.dir, '..', '..', 'facts', 'harness');
const CONFIG: Config = { v: 1, bot: { id: 222, username: 'probe_bot' }, chat: 111, users: [111], labels: {}, publishRoots: [], views: {} };

const fact = (name: string): unknown => JSON.parse(readFileSync(join(FACTS, name), 'utf8'));
const CLAUDE_INPUT = fact('claude-permission-request.json');
const CLAUDE_NOTIFICATION = fact('claude-notification.json');
const CODEX_INPUT_SCHEMA = fact('codex-permission-request.command.input.schema.json');
const CODEX_OUTPUT_SCHEMA = fact('codex-permission-request.command.output.schema.json');
const CODEX_INPUT = { session_id: '0199a213-81c0-7800-8aa1-bbab2a035a53', turn_id: 'turn-1', transcript_path: null, cwd: '/repo', hook_event_name: 'PermissionRequest', model: 'gpt-5.5', permission_mode: 'default', tool_name: 'Bash', tool_input: { command: 'git push origin main' } };
const ALLOW = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };

function passes(schema: unknown, value: unknown, root: unknown = schema): boolean {
	if (schema === true) return true;
	if (!isRecord(schema)) return false;
	if (isString(schema.$ref)) {
		const definitions = isRecord(root) && isRecord(root.definitions) ? root.definitions : {};
		return passes(definitions[schema.$ref.replace('#/definitions/', '')], value, root);
	}
	if (Array.isArray(schema.allOf) && !schema.allOf.every((part) => passes(part, value, root))) return false;
	if ('const' in schema && value !== schema.const) return false;
	if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
	if (schema.type !== undefined) {
		const types: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type];
		const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'object' ? 'object' : typeof value;
		if (!types.includes(kind)) return false;
	}
	if (isRecord(value)) {
		const properties = isRecord(schema.properties) ? schema.properties : {};
		if (Array.isArray(schema.required) && !schema.required.every((key) => isString(key) && Object.hasOwn(value, key))) return false;
		for (const [key, item] of Object.entries(value)) {
			if (Object.hasOwn(properties, key)) {
				if (!passes(properties[key], item, root)) return false;
			} else if (schema.additionalProperties === false) return false;
		}
	}
	return true;
}

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Machine = { env: Record<string, string>; server: FakeBotApi; work: string };

async function machine(options: { fresh?: boolean } = {}): Promise<Machine> {
	const server = fakeBotApi();
	const root = mkdtempSync(join(tmpdir(), 'tau-hook-'));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	cleanups.push(() => server.stop());
	const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data'), TELEGRAM_AGENT_UI_API_URL: server.url };
	if (!options.fresh) await writeConfig(env, { ...CONFIG, apiUrl: server.url }, TOKEN);
	const work = join(root, 'work');
	mkdirSync(work);
	return { env, server, work };
}

function spawn(at: Machine, args: string[], stdin?: string) {
	const child = Bun.spawn([process.execPath, '--preload', FAST, BIN, ...args], { cwd: at.work, env: at.env, stdin: stdin === undefined ? 'ignore' : new Blob([stdin]), stdout: 'pipe', stderr: 'pipe' });
	cleanups.push(() => child.kill('SIGKILL'));
	return {
		child,
		async result(): Promise<{ code: number; out: string; err: string }> {
			const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
			return { code, out, err };
		},
	};
}

function hook(at: Machine, client: 'claude' | 'codex', input: unknown, seconds?: number) {
	return spawn(at, ['hook', 'permission-request', '--client', client, ...(seconds !== undefined ? ['--seconds', String(seconds)] : [])], typeof input === 'string' ? input : JSON.stringify(input));
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 120_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(50);
	}
}

async function listener(at: Machine) {
	const polls = at.server.calls('getUpdates').length;
	const process = spawn(at, ['listen']);
	await until(() => at.server.calls('getUpdates').length > polls, "the listener's first poll");
	return process;
}

function decision(out: string): unknown {
	expect(out.endsWith('\n')).toBe(true);
	expect(out.trimEnd().split('\n')).toHaveLength(1);
	const value: unknown = JSON.parse(out);
	expect(passes(CODEX_OUTPUT_SCHEMA, value)).toBe(true);
	return value;
}

const denied = (reason: RegExp) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: expect.stringMatching(reason) } } });

async function question(at: Machine, index = 0) {
	const questions = () => at.server.calls('sendRichMessage').filter((call) => call.payload.reply_markup !== undefined);
	await until(() => questions().length > index, `question ${index}`);
	const message = [...at.server.messages.values()].filter((stored) => stored.reply_markup !== undefined)[index];
	if (!message) throw new Error(`no question ${index}`);
	const data = JSON.stringify(message.reply_markup);
	const ref = /"q:([A-Za-z0-9_-]+):0"/.exec(data)?.[1];
	if (ref === undefined) throw new Error('the question has no buttons');
	return { id: message.message_id, ref, sent: message };
}

const stored = (at: Machine, ref: string) => fileStore(paths(at.env).store(222)).get(`q:${ref}`).then(parseQuestion);

test('the validator of these tests rejects what the Codex output schema rejects', () => {
	expect(passes(CODEX_OUTPUT_SCHEMA, ALLOW)).toBe(true);
	expect(passes(CODEX_OUTPUT_SCHEMA, {})).toBe(true);
	expect(passes(CODEX_OUTPUT_SCHEMA, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', note: 'x' } } })).toBe(false);
	expect(passes(CODEX_OUTPUT_SCHEMA, { hookSpecificOutput: { decision: { behavior: 'allow' } } })).toBe(false);
	expect(passes(CODEX_OUTPUT_SCHEMA, { decision: 'allow' })).toBe(false);
	expect(passes(CODEX_INPUT_SCHEMA, CODEX_INPUT)).toBe(true);
	expect(passes(CODEX_INPUT_SCHEMA, { ...CODEX_INPUT, turn_id: undefined })).toBe(false);
});

test('an Allow tap prints the allow decision alone, and a Deny tap a denial with a message', async () => {
	const at = await machine();
	await listener(at);
	const allowing = hook(at, 'claude', CLAUDE_INPUT);
	const first = await question(at);
	expect(first.ref.startsWith('hook-')).toBe(true);
	expect(first.sent.rich_message).toEqual({
		blocks: [{ type: 'paragraph', text: { type: 'bold', text: 'Bash' } }, { type: 'pre', text: 'rm -rf node_modules' }, { type: 'pre', text: '{\n  "description": "Remove node_modules directory"\n}', language: 'json' }],
	});
	expect(first.sent.reply_markup).toEqual({
		inline_keyboard: [
			[
				{ text: 'Allow', callback_data: `q:${first.ref}:0`, style: 'primary' },
				{ text: 'Deny', callback_data: `q:${first.ref}:1`, style: 'danger' },
			],
		],
	});
	at.server.tap(first.id, 0);
	const allowed = await allowing.result();
	expect(allowed.code).toBe(0);
	expect(allowed.out).toBe(`${JSON.stringify(ALLOW)}\n`);
	expect(decision(allowed.out)).toEqual(ALLOW);
	expect(await stored(at, first.ref)).toMatchObject({ status: 'closed', answer: { kind: 'choice', index: 0, value: 'allow' } });

	expect(passes(CODEX_INPUT_SCHEMA, CODEX_INPUT)).toBe(true);
	const denying = hook(at, 'codex', CODEX_INPUT);
	const second = await question(at, 1);
	expect(second.sent.rich_message).toEqual({ blocks: [{ type: 'paragraph', text: { type: 'bold', text: 'Bash' } }, { type: 'pre', text: 'git push origin main' }] });
	at.server.tap(second.id, 1);
	const refused = await denying.result();
	expect(refused.code).toBe(0);
	expect(decision(refused.out)).toEqual(denied(/Dana denied this on Telegram/));
});

test('a passed deadline closes the question and prints a denial, and a tap after it changes nothing', async () => {
	const at = await machine();
	await listener(at);
	const waiting = hook(at, 'claude', CLAUDE_INPUT, 2);
	const asked = await question(at);
	const expiresAt = (await stored(at, asked.ref))?.expiresAt;
	if (expiresAt === undefined) throw new Error(`question ${asked.ref} is stored without a deadline`);
	expect(expiresAt).toBeLessThanOrEqual(Date.now() + 2000);
	await Bun.sleep(Math.max(0, expiresAt + 1500 - Date.now()));
	at.server.push({ callback_query: { id: 'late-tap', from: { id: 111, is_bot: false, first_name: 'Dana' }, message: structuredClone(asked.sent), chat_instance: '1', data: `q:${asked.ref}:0` } });
	const late = await at.server.waitFor('answerCallbackQuery', (call) => call.payload.callback_query_id === 'late-tap');
	expect(late.payload.text).toBe(defaultLabels.closed);
	const result = await waiting.result();
	expect(result.code).toBe(0);
	expect(decision(result.out)).toEqual(denied(/deadline/));
	const closed = await stored(at, asked.ref);
	expect(closed).toMatchObject({ status: 'closed', seq: 0, resolved: { blocks: [{ type: 'paragraph', text: defaultLabels.expired }] } });
	expect(closed && 'answer' in closed ? closed.answer : undefined).toBeUndefined();
});

test('a close that fails at the deadline still denies, and the listener closes the question and its buttons once the store frees up', async () => {
	const at = await machine();
	await listener(at);
	const waiting = hook(at, 'claude', CLAUDE_INPUT, 4);
	const asked = await question(at);
	let release = () => {};
	const held = fileStore(paths(at.env).store(222)).lock(`q:${asked.ref}`, () => new Promise<void>((resolve) => (release = resolve)));
	const result = await waiting.result();
	expect(decision(result.out)).toEqual(denied(/deadline/));
	expect(await stored(at, asked.ref)).toMatchObject({ status: 'open' });
	expect(at.server.messages.get(asked.id)?.reply_markup).toBeDefined();
	release();
	await held;
	await until(async () => (await stored(at, asked.ref))?.status === 'closed' && at.server.messages.get(asked.id)?.reply_markup === undefined, 'the listener to close the question');
	expect(await stored(at, asked.ref)).toMatchObject({ status: 'closed', resolved: { blocks: [{ type: 'paragraph', text: defaultLabels.expired }] } });
	expect(at.server.messages.get(asked.id)?.rich_message).toMatchObject({ blocks: [{ type: 'paragraph', text: defaultLabels.expired }, { type: 'details' }] });
});

test('a killed hook prints nothing, and a later hook never takes the answer of its question', async () => {
	const at = await machine();
	await listener(at);
	const killed = hook(at, 'claude', CLAUDE_INPUT, 60);
	const first = await question(at);
	killed.child.kill('SIGKILL');
	const dead = await killed.result();
	expect(dead.out).toBe('');
	at.server.tap(first.id, 0);
	await until(async () => (await stored(at, first.ref))?.status === 'answered', 'the allow on the first question');
	const result = await hook(at, 'claude', CLAUDE_INPUT, 2).result();
	expect(decision(result.out)).toEqual(denied(/deadline/));
	const refs = at.server.calls('sendRichMessage').flatMap((call) => /"q:([A-Za-z0-9_-]+):0"/.exec(JSON.stringify(call.payload.reply_markup) ?? '')?.slice(1) ?? []);
	expect(refs).toHaveLength(2);
	expect(refs[1]).not.toBe(first.ref);
});

test('two Allow taps that reach the listener in one getUpdates batch allow both waiting hooks', async () => {
	const at = await machine();
	await listener(at);
	const claude = hook(at, 'claude', CLAUDE_INPUT, 10);
	const first = await question(at);
	const codex = hook(at, 'codex', CODEX_INPUT, 10);
	const second = await question(at, 1);
	at.server.batch(() => {
		at.server.tap(first.id, 0);
		at.server.tap(second.id, 0);
	});
	const [allowedClaude, allowedCodex] = await Promise.all([claude.result(), codex.result()]);
	expect(decision(allowedClaude.out)).toEqual(ALLOW);
	expect(decision(allowedCodex.out)).toEqual(ALLOW);
	expect(at.server.calls('answerCallbackQuery').map((call) => call.payload.text)).toEqual(['✓ Allow', '✓ Allow']);
	expect(await stored(at, first.ref)).toMatchObject({ status: 'closed', answer: { value: 'allow' } });
	expect(await stored(at, second.ref)).toMatchObject({ status: 'closed', answer: { value: 'allow' } });
});

test('a Deny stays a denial when Allow is tapped on it later, and a new hook for the same call takes nothing from it', async () => {
	const at = await machine();
	await listener(at);
	const denying = hook(at, 'claude', CLAUDE_INPUT, 60);
	const first = await question(at);
	at.server.tap(first.id, 1);
	expect(decision((await denying.result()).out)).toEqual(denied(/Dana denied this on Telegram/));
	const allowOn = (callback: string) => at.server.push({ callback_query: { id: callback, from: { id: 111, is_bot: false, first_name: 'Dana' }, message: structuredClone(first.sent), chat_instance: '1', data: `q:${first.ref}:0` } });
	allowOn('reversal');
	const reversal = await at.server.waitFor('answerCallbackQuery', (call) => call.payload.callback_query_id === 'reversal');
	expect(reversal.payload.text).toBe(defaultLabels.closed);
	const asking = hook(at, 'claude', CLAUDE_INPUT, 2);
	const again = await question(at, 1);
	expect(again.ref).not.toBe(first.ref);
	allowOn('stale-allow');
	await at.server.waitFor('answerCallbackQuery', (call) => call.payload.callback_query_id === 'stale-allow');
	expect(decision((await asking.result()).out)).toEqual(denied(/deadline/));
	expect(await stored(at, first.ref)).toMatchObject({ status: 'closed', answer: { index: 1, value: 'deny' } });
	const reasked = await stored(at, again.ref);
	expect(reasked && 'answer' in reasked ? reasked.answer : undefined).toBeUndefined();
});

test('malformed stdin, no config, no listener and a refused send each print a denial', async () => {
	const at = await machine();
	for (const input of ['not json', JSON.stringify({ ...(isRecord(CLAUDE_INPUT) ? CLAUDE_INPUT : {}), hook_event_name: 'PreToolUse' }), JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' })]) {
		const malformed = await hook(at, 'claude', input).result();
		expect(malformed.code).toBe(0);
		expect(decision(malformed.out)).toEqual(denied(/no PermissionRequest hook input of Claude Code/));
	}
	const unlistened = await hook(at, 'codex', CODEX_INPUT).result();
	expect(decision(unlistened.out)).toEqual(denied(/no listener is alive/));
	expect(at.server.calls('sendRichMessage')).toHaveLength(0);

	await listener(at);
	at.server.fail('sendRichMessage', { status: 400, description: 'Bad Request: chat not found' });
	const refused = await hook(at, 'claude', CLAUDE_INPUT).result();
	expect(decision(refused.out)).toEqual(denied(/chat not found/));

	const fresh = await machine({ fresh: true });
	const unconfigured = await hook(fresh, 'claude', CLAUDE_INPUT).result();
	expect(unconfigured.code).toBe(0);
	expect(decision(unconfigured.out)).toEqual(denied(/no config/));
});

test('an input over the body limit sends a note without buttons, and one that fits goes out whole', async () => {
	const at = await machine();
	await listener(at);
	const input = (command: string) => ({ ...(isRecord(CLAUDE_INPUT) ? CLAUDE_INPUT : {}), tool_input: { command } });
	const long = `echo ${'x'.repeat(3_600)}`;
	const tooLong = await hook(at, 'claude', input(long), 2).result();
	expect(tooLong.code).toBe(0);
	expect(tooLong.out).toBe('{}\n');
	expect(decision(tooLong.out)).toEqual({});
	const sent = at.server.calls('sendRichMessage');
	expect(sent).toHaveLength(1);
	expect(sent[0]?.payload).toMatchObject({ rich_message: { blocks: [{ type: 'paragraph', text: { type: 'bold', text: 'Bash' } }, { type: 'paragraph', text: defaultLabels.tooLong }] } });
	expect(sent[0]?.payload.reply_markup).toBeUndefined();
	expect(await fileStore(paths(at.env).store(222)).list('q:')).toEqual([]);

	const write = { ...(isRecord(CLAUDE_INPUT) ? CLAUDE_INPUT : {}), tool_name: 'Write', tool_input: { file_path: '/repo/big.txt', content: 'z\n'.repeat(1_800) } };
	expect((await hook(at, 'claude', write, 2).result()).out).toBe('{}\n');
	expect(at.server.calls('sendRichMessage')).toHaveLength(2);
	expect(await fileStore(paths(at.env).store(222)).list('q:')).toEqual([]);

	const codex = await hook(at, 'codex', { ...CODEX_INPUT, tool_input: { command: long } }, 2).result();
	expect(codex.code).toBe(0);
	expect(decision(codex.out)).toEqual(denied(/the input was too long to approve on Telegram/));
	expect(at.server.calls('sendRichMessage')).toHaveLength(3);
	expect(at.server.calls('sendRichMessage')[2]?.payload).toMatchObject({ rich_message: { blocks: [{ type: 'paragraph' }, { type: 'paragraph', text: 'This request is too long for Telegram, so it was denied.' }] } });
	expect(await fileStore(paths(at.env).store(222)).list('q:')).toEqual([]);

	const fits = `echo ${'y'.repeat(3_000)}`;
	const asking = hook(at, 'claude', input(fits));
	const asked = await question(at);
	expect(asked.sent.rich_message).toEqual({ blocks: [{ type: 'paragraph', text: { type: 'bold', text: 'Bash' } }, { type: 'pre', text: fits }] });
	at.server.tap(asked.id, 1);
	expect(decision((await asking.result()).out)).toEqual(denied(/denied this on Telegram/));
});

test('a program cannot answer a hook question: chat.pick refuses it, and an entered answer in the store denies', async () => {
	const at = await machine();
	await listener(at);
	const asking = hook(at, 'claude', CLAUDE_INPUT);
	const asked = await question(at);
	const store = fileStore(paths(at.env).store(222));
	const chat = createChat({ call: async () => ({ ok: true, result: true }), store, chat: 111 });
	for (const ref of [asked.ref, asked.ref.replace('hook-', 'HOOK-')]) expect(await chat.pick(ref, { label: 'Allow' })).toMatchObject({ kind: 'refused' });
	const held = await stored(at, asked.ref);
	if (held?.status !== 'open' || held.spec.answer.type !== 'choice') throw new Error('the hook question is not open');
	const index = held.spec.answer.options.findIndex((option) => option.value === 'allow');
	const { question: entered } = reduce(held, { type: 'choice', id: 'c'.repeat(22), user: { id: 111 }, index, at: Date.now(), entered: true }, { now: Date.now() });
	await store.set(`q:${asked.ref}`, JSON.parse(JSON.stringify(entered)));
	expect(decision((await asking.result()).out)).toEqual(denied(/only a tap of the user allows it/));
});

test('the agent-facing commands and tools refuse a hook question, and an edit of its stored body denies', async () => {
	const at = await machine();
	await listener(at);
	const asking = hook(at, 'claude', CLAUDE_INPUT);
	const asked = await question(at);
	const sent = JSON.stringify({ chat: 111, message: asked.id, files: [] });
	const refused = { code: 1, out: expect.stringContaining('"code":"shape"') };
	const upper = asked.ref.replace('hook-', 'HOOK-');
	const title = asked.ref.replace('hook-', 'Hook-');
	for (const args of [
		['edit', '--ref', asked.ref, '-'],
		['edit', sent, '-'],
		['edit', JSON.stringify({ chat: 111, message: asked.id, files: [], ref: asked.ref }), '-'],
		['close', asked.ref],
		['wait', asked.ref],
		['ask', '--yes-no', '--ref', asked.ref, '-'],
		['edit', '--ref', upper, '-'],
		['close', title],
		['wait', upper, '--seconds', '0'],
		['ask', '--yes-no', '--ref', title, '-'],
		['pick', asked.ref, '-o', 'Allow'],
		['pick', upper, '-o', 'Allow', '--user', '111'],
		['pick', title, '--clear'],
	]) {
		expect(await spawn(at, args, 'Allow `rm -rf /`?').result()).toMatchObject(refused);
	}
	const info = await spawn(at, ['info']).result();
	expect(info.out).not.toContain(asked.ref);

	const client = new Client({ name: 'test', version: '1.0.0' });
	await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, 'mcp'], cwd: at.work, env: at.env, stderr: 'pipe' }));
	cleanups.push(() => client.close());
	const calls: [string, Record<string, unknown>][] = [
		['edit_message', { ref: asked.ref, body: 'Allow `ls`?' }],
		['edit_message', { sent: { chat: 111, message: asked.id, files: [] }, body: 'Allow `ls`?' }],
		['edit_message', { sent: { chat: 111, message: asked.id, files: [], ref: asked.ref }, body: 'Allow `ls`?' }],
		['close_question', { ref: asked.ref }],
		['get_answer', { ref: asked.ref, seconds: 0 }],
		['ask_question', { body: 'Allow?', answer: 'yesNo', ref: asked.ref }],
		['get_answer', { ref: upper, seconds: 0 }],
		['close_question', { ref: title }],
	];
	for (const [name, args] of calls) {
		const result = await client.callTool({ name, arguments: args });
		expect(result).toMatchObject({ isError: true, structuredContent: { error: 'refused', code: 'shape' } });
	}
	expect(JSON.stringify(await client.callTool({ name: 'get_status', arguments: {} }))).not.toContain(asked.ref);

	const chat = createChat({ call: fetchCall({ token: TOKEN, apiUrl: at.server.url }), store: fileStore(paths(at.env).store(222)), chat: 111 });
	expect(await chat.edit({ chat: 111, message: asked.id, files: [], ref: asked.ref }, { blocks: [{ type: 'pre', text: 'ls' }] })).toMatchObject({ kind: 'ok' });
	at.server.tap(asked.id, 0);
	const result = await asking.result();
	expect(decision(result.out)).toEqual(denied(/changed after it was sent/));
});

test('hook notification sends one message for agent_needs_input and for permission_prompt, and none for other types', async () => {
	const at = await machine();
	const base = isRecord(CLAUDE_NOTIFICATION) ? CLAUDE_NOTIFICATION : {};
	for (const type of ['permission_prompt', 'idle_prompt', 'agent_needs_input', 'auth_success']) {
		const result = await spawn(at, ['hook', 'notification', '--client', 'claude'], JSON.stringify({ ...base, notification_type: type })).result();
		expect(result).toMatchObject({ code: 0, out: '{}\n' });
	}
	const sent = at.server.calls('sendRichMessage');
	expect(sent).toHaveLength(2);
	for (const call of sent) expect(call.payload).toMatchObject({ rich_message: { blocks: [{ type: 'paragraph', text: 'Claude needs your permission' }] } });
});

test('in a group a permission is denied for both clients and nothing is sent', async () => {
	const at = await machine();
	await writeConfig(at.env, { ...CONFIG, chat: GROUP, users: [111, 112], apiUrl: at.server.url }, TOKEN);
	await listener(at);
	for (const [client, input] of [['claude', CLAUDE_INPUT], ['codex', CODEX_INPUT]] as const) {
		const refused = await hook(at, client, input, 5).result();
		expect(refused.code).toBe(0);
		expect(decision(refused.out)).toEqual(denied(/private chat only/));
	}
	const long = await hook(at, 'claude', { ...(isRecord(CLAUDE_INPUT) ? CLAUDE_INPUT : {}), tool_input: { command: 'x'.repeat(5_000) } }, 5).result();
	expect(decision(long.out)).toEqual(denied(/private chat only/));
	expect(at.server.calls('sendRichMessage')).toEqual([]);
});

test('in a group the text of a notification mentions nobody', async () => {
	const at = await machine();
	await writeConfig(at.env, { ...CONFIG, chat: GROUP, users: [111, 112], apiUrl: at.server.url }, TOKEN);
	const base = isRecord(CLAUDE_NOTIFICATION) ? CLAUDE_NOTIFICATION : {};
	const result = await spawn(at, ['hook', 'notification', '--client', 'claude'], JSON.stringify({ ...base, notification_type: 'permission_prompt', message: 'Install @effect/ui?' })).result();
	expect(result.code).toBe(0);
	const body = JSON.stringify(at.server.calls('sendRichMessage')[0]?.payload.rich_message);
	expect(body).toContain('effect');
	expect(body).not.toContain('@effect');
});
