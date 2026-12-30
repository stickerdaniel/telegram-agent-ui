import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Config, paths, writeConfig } from '../commands/config.ts';
import { EXIT } from '../commands/result.ts';
import { fileStore } from '../store/file.ts';
import { fakeBotApi, GROUP, TOKEN } from '../telegram/fake-server.ts';

setDefaultTimeout(240_000);

const BIN = join(import.meta.dir, 'bin.ts');
const FAST = join(import.meta.dir, 'fast-clock.ts');
const HOME = 111;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const GIT = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' };
const git = (cwd: string, ...args: string[]) => void execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], { cwd, env: GIT, stdio: 'pipe' });

async function machine(change: (root: string) => Partial<Config> = (root) => ({ chats: { web: GROUP }, projects: { [join(root, 'web')]: 'web' } })) {
	const server = fakeBotApi();
	server.setMember(111, 'Dana');
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'tau-cli-project-')));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	cleanups.push(() => server.stop());
	const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data') };
	await writeConfig(env, { v: 1, bot: { id: 222, username: 'probe_bot' }, chat: HOME, users: [111], labels: {}, publishRoots: [], views: {}, apiUrl: server.url, ...change(root) }, TOKEN);
	const [web, shop, plain] = [join(root, 'web'), join(root, 'web-shop'), join(root, 'plain')];
	for (const path of [web, shop]) git(root, 'init', '--quiet', path);
	mkdirSync(plain);
	const store = fileStore(paths(env).store(222));

	function spawn(cwd: string, args: string[], stdin = 'Build passed?') {
		const child = Bun.spawn([process.execPath, '--preload', FAST, BIN, ...args], { cwd, env, stdin: new Blob([stdin]), stdout: 'pipe', stderr: 'ignore' });
		cleanups.push(() => child.kill('SIGKILL'));
		return {
			child,
			async result(): Promise<{ code: number; out: Record<string, unknown> }> {
				const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
				return { code, out: JSON.parse(text) };
			},
		};
	}
	const run = (cwd: string, args: string[], stdin?: string) => spawn(cwd, args, stdin).result();
	const heard = (record: { chats?: number[] } = { chats: [HOME, GROUP] }) => store.set('listener', { v: 1, heartbeat: Date.now(), deciders: true, ...record });
	const chats = () => server.calls('sendRichMessage').map((call) => call.payload.chat_id);
	return { root, web, shop, plain, env, server, spawn, run, heard, chats, store };
}

const listen = async (at: Awaited<ReturnType<typeof machine>>) => {
	at.spawn(at.plain, ['listen']);
	await at.server.waitFor('getUpdates', (call) => call.payload.timeout !== 0);
};

test('a question from a repository and from its worktree lands in the group of the project, a tap there answers it, and close from elsewhere ends it there', async () => {
	const at = await machine();
	git(at.web, 'commit', '--quiet', '--allow-empty', '-m', 'first');
	git(at.web, 'worktree', 'add', '--quiet', join(at.root, 'fix'));
	mkdirSync(join(at.web, 'src'));
	await listen(at);
	const ask = (cwd: string, ref: string) => at.run(cwd, ['ask', '--ref', ref, '-o', 'Merge', '-o', 'Wait', '-']);
	expect(await ask(join(at.web, 'src'), 'web')).toMatchObject({ code: 0, out: { ref: 'web', status: 'pending' } });
	expect(await ask(join(at.root, 'fix'), 'fix')).toMatchObject({ code: 0 });
	expect(await ask(at.shop, 'shop')).toMatchObject({ code: 0 });
	expect(await ask(at.plain, 'plain')).toMatchObject({ code: 0 });
	expect(at.chats()).toEqual([GROUP, GROUP, HOME, HOME]);

	at.server.tap(1001, 1, { chat: GROUP });
	expect(await at.run(at.plain, ['wait', 'web', '--seconds', '50'])).toMatchObject({ out: { status: 'answered', answer: { label: 'Wait' }, by: { id: 111 } } });
	expect(await at.run(at.plain, ['wait', 'shop', '--seconds', '0'])).toMatchObject({ out: { status: 'pending' } });

	expect(await at.run(at.plain, ['pick', 'fix', '-o', 'Merge'])).toMatchObject({ code: 0, out: { status: 'answered' } });
	expect(at.server.calls('getChatMember').map((call) => call.payload.chat_id)).toEqual([GROUP]);
	expect(await at.run(at.plain, ['close', 'web', '-'], 'Ask @stranger.')).toMatchObject({ code: EXIT.refused, out: { code: 'shape', message: expect.stringContaining('@stranger') } });
	expect(await at.run(at.shop, ['edit', '--ref', 'web', '-'], 'Merge it now?')).toMatchObject({ code: 0 });
	expect(at.server.messages.get(1001, GROUP)?.rich_message).toMatchObject({ markdown: 'Merge it now?' });
	expect(await at.run(at.plain, ['close', 'web', '-'], 'Merged.')).toMatchObject({ code: 0, out: { status: 'closed', sent: { chat: GROUP, message: 1001 } } });
	expect(at.server.messages.get(1001, GROUP)?.reply_markup).toMatchObject({ inline_keyboard: [[{ text: '✓ Wait' }]] });
	expect(at.server.messages.get(1001, HOME)?.reply_markup).toBeDefined();
	expect(await at.run(at.web, ['close', 'plain'])).toMatchObject({ code: 0, out: { sent: { chat: HOME, message: 1002 } } });
	expect(await at.run(at.shop, ['close', 'shop', '-'], 'Ask @stranger.')).toMatchObject({ code: 0 });
});

test('a new version of a question goes to the chat of the old one, unless --chat or --home names another', async () => {
	const at = await machine();
	await listen(at);
	const ask = (cwd: string, ref: string, ...flags: string[]) => at.run(cwd, ['ask', '--ref', ref, '--yes-no', ...flags, '-']);
	await ask(at.web, 'one', '--home');
	expect(await ask(at.web, 'two', '--version-of', 'one')).toMatchObject({ code: 0, out: { ref: 'two' } });
	expect(await ask(at.plain, 'three', '--version-of', 'two', '--chat', 'web')).toMatchObject({ code: 0 });
	expect(await ask(at.plain, 'four', '--version-of', 'three')).toMatchObject({ code: 0 });
	expect(await ask(at.web, 'five', '--version-of', 'four', '--home')).toMatchObject({ code: 0 });
	expect(at.chats()).toEqual([HOME, HOME, GROUP, GROUP, HOME]);
});

test('a new version finds its chat after the old question was cleaned up, and after the group got a new id', async () => {
	const at = await machine();
	await at.heard();
	const ask = (cwd: string, ref: string, ...flags: string[]) => at.run(cwd, ['ask', '--ref', ref, '--yes-no', ...flags, '-']);
	await ask(at.web, 'one');
	await ask(at.web, 'two', '--version-of', 'one');
	await at.store.set('t:one', { v: 1, at: Date.now() });
	await at.store.delete('q:one');
	expect(await ask(at.plain, 'two', '--version-of', 'one')).toMatchObject({ code: 0, out: { ref: 'two', status: 'pending' } });

	const file = paths(at.env).configFile;
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), chats: { web: -1009 } }));
	await at.heard({ chats: [HOME, -1009] });
	expect(await ask(at.web, 'three', '--version-of', 'two')).toMatchObject({ code: 0 });
	expect(at.chats()).toEqual([GROUP, GROUP, -1009]);
});

test('submodules and bare repositories beside the one with a group send to the private chat', async () => {
	const at = await machine((root) => ({ chats: { one: GROUP, bare: -4000 }, projects: { [join(root, 'web', '.git', 'modules', 'libs', 'one')]: 'one', [join(root, 'one.git')]: 'bare' } }));
	git(at.shop, 'commit', '--quiet', '--allow-empty', '-m', 'first');
	for (const name of ['one', 'two']) {
		git(at.web, 'submodule', '--quiet', 'add', at.shop, `libs/${name}`);
		git(at.root, 'init', '--quiet', '--bare', `${name}.git`);
	}
	const sent = await Promise.all([join(at.web, 'libs', 'one'), join(at.web, 'libs', 'two'), at.web, join(at.root, 'one.git'), join(at.root, 'two.git')].map((cwd) => at.run(cwd, ['send', '-'])));
	expect(sent.map(({ out }) => out.chat)).toEqual([GROUP, HOME, HOME, -4000, HOME]);
});

test('the questions and notifications of the hooks stay in the private chat', async () => {
	const at = await machine();
	await listen(at);
	const asked = at.run(at.web, ['hook', 'permission-request', '--client', 'claude'], JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'git push' } }));
	await at.server.waitFor('sendRichMessage');
	await at.run(at.web, ['hook', 'notification', '--client', 'claude'], JSON.stringify({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Waiting' }));
	expect(at.chats()).toEqual([HOME, HOME]);
	at.server.tap(1001, 0, { chat: HOME });
	expect(await asked).toMatchObject({ code: 0, out: { hookSpecificOutput: { decision: { behavior: 'allow' } } } });
});

test('without projects in the config, or with one whose chat is gone, a repository sends to the private chat', async () => {
	const bare = await machine(() => ({ chats: { web: GROUP } }));
	const gone = await machine();
	const file = paths(gone.env).configFile;
	const { chats: _chats, ...left } = JSON.parse(readFileSync(file, 'utf8'));
	writeFileSync(file, JSON.stringify(left));
	await Promise.all(
		[bare, gone].map(async (at) => {
			await at.heard({});
			expect(await at.run(at.web, ['send', '-'])).toMatchObject({ code: 0, out: { chat: HOME, message: 1001 } });
			expect(await at.run(at.web, ['send', '--topic', '7', '-'])).toMatchObject({ code: 0, out: { chat: HOME, topic: 7 } });
			expect(await at.run(at.web, ['ask', '--yes-no', '-'])).toMatchObject({ code: 0 });
			expect(new Set(at.server.received.map((call) => call.payload.chat_id))).toEqual(new Set([HOME]));
		}),
	);
});

test('with the private chat alone a message id needs no chat', async () => {
	const at = await machine(() => ({}));
	expect(await at.run(at.web, ['send', '-'])).toMatchObject({ out: { chat: HOME, message: 1001 } });
	expect(await at.run(at.web, ['send', '--reply-to', '1001', '-'])).toMatchObject({ code: 0 });
	expect(await at.run(at.web, ['react', '1001', '👍'])).toMatchObject({ code: 0 });
	expect(await at.run(at.web, ['delete', '1001'])).toMatchObject({ code: 0, out: { deleted: [1001] } });
});

test('a ref asked in one group is refused in another chat, so no project gets the answer of another', async () => {
	const at = await machine((root) => ({ chats: { web: GROUP, shop: -4000 }, projects: { [join(root, 'web')]: 'web', [join(root, 'web-shop')]: 'shop' } }));
	await at.heard({ chats: [HOME, GROUP, -4000] });
	const ask = (cwd: string, ...where: string[]) => at.run(cwd, ['ask', '--ref', 'release', '--yes-no', ...where, '-'], 'Release now?');
	expect(await ask(at.web)).toMatchObject({ code: 0 });
	for (const again of [await ask(at.shop), await ask(at.web, '--home')]) expect(again).toMatchObject({ code: EXIT.refused, out: { code: 'ref-conflict', message: expect.stringContaining(String(GROUP)) } });
	expect(await ask(at.web)).toMatchObject({ code: 0, out: { status: 'pending' } });
	expect(at.chats()).toEqual([GROUP]);
});

test('with several chats a message id needs --home or --chat from any directory, which reach the right one of two messages with that id', async () => {
	const at = await machine();
	expect(await at.run(at.web, ['send', '-'])).toMatchObject({ out: { chat: GROUP, message: 1001 } });
	expect(await at.run(at.web, ['send', '--home', '-'])).toMatchObject({ out: { chat: HOME, message: 1001 } });
	const before = at.server.received.length;
	const both = expect.stringMatching(/--chat web .*--home/);
	const refusals = await Promise.all([at.web, at.plain].flatMap((cwd) => [['delete', '1001'], ['react', '1001', '👍'], ['send', '--reply-to', '1001', '-'], ['ask', '--text', '--reply-to', '1001', '-']].map((args) => at.run(cwd, args))));
	for (const refusal of refusals) expect(refusal).toMatchObject({ code: EXIT.refused, out: { code: 'chat', message: both } });
	expect(at.server.received).toHaveLength(before);

	await at.run(at.web, ['react', '1001', '👍', '--chat', 'web']);
	await at.run(at.web, ['react', '1001', '👀', '--home']);
	expect(at.server.calls('setMessageReaction').map((call) => call.payload.chat_id)).toEqual([GROUP, HOME]);
	expect(await at.run(at.web, ['send', '--reply-to', '1001', '--chat', 'web', '-'])).toMatchObject({ out: { chat: GROUP, message: 1002 } });
	expect(at.server.messages.get(1002, GROUP)?.reply_to_message).toMatchObject({ chat: { id: GROUP } });
	expect(await at.run(at.web, ['delete', '1001', '--home'])).toMatchObject({ code: 0, out: { deleted: [1001] } });
	expect(at.server.messages.values().map(({ chat, message_id: id }) => [chat.id, id])).toEqual([[GROUP, 1001], [GROUP, 1002]]);
	expect(await at.run(at.plain, ['delete', '1001', '--chat', 'web'])).toMatchObject({ code: 0, out: { deleted: [1001] } });
});

test('--chat takes a name of chats, --home the private chat, and a topic stays in the private chat', async () => {
	const at = await machine((root) => ({ chats: { web: GROUP, home: -4000 }, projects: { [join(root, 'web')]: 'web' } }));
	expect(await at.run(at.plain, ['send', '--chat', 'home', '-'])).toMatchObject({ out: { chat: -4000 } });
	expect(await at.run(at.web, ['send', '--home', '--topic', '7', '-'])).toMatchObject({ out: { chat: HOME, topic: 7 } });
	const sent = at.server.received.length;
	expect(await at.run(at.web, ['send', '--chat', 'web', '--home', '-'])).toMatchObject({ code: EXIT.usage });
	expect(await at.run(at.web, ['send', '--chat', 'docs', '-'])).toMatchObject({ code: EXIT.refused, out: { code: 'chat', message: expect.stringContaining('docs') } });
	for (const where of [[], ['--chat', 'web']]) expect(await at.run(at.web, ['send', '--topic', '7', ...where, '-'])).toMatchObject({ code: EXIT.refused, out: { message: expect.stringContaining('--home') } });
	expect(at.server.received).toHaveLength(sent);
});

test('edit changes the message its Sent names, from any directory, and refuses a Sent that mixes two chats', async () => {
	const at = await machine();
	await at.heard();
	const asked = await at.run(at.web, ['ask', '--ref', 'q1', '--text', '-']);
	expect(asked).toMatchObject({ code: 0 });
	const { out: sent } = await at.run(at.plain, ['send', '-']);
	const { out: grouped } = await at.run(at.web, ['send', '-']);
	expect([sent.message, grouped.message]).toEqual([1001, 1002]);
	expect(await at.run(at.plain, ['edit', JSON.stringify(grouped), '-'], 'Build failed.')).toMatchObject({ code: 0 });
	expect(await at.run(at.web, ['edit', JSON.stringify(sent), '-'], 'Build failed.')).toMatchObject({ code: 0 });
	expect(at.server.calls('editMessageText').map((call) => [call.payload.chat_id, call.payload.message_id])).toEqual([[GROUP, 1002], [HOME, 1001]]);
	expect(await at.run(at.plain, ['edit', JSON.stringify({ ...sent, ref: 'q1' }), '-'], 'Ask @stranger?')).toMatchObject({ code: EXIT.refused, out: { code: 'unknown-ref' } });
	expect(await at.run(at.plain, ['edit', JSON.stringify({ ...sent, chat: -4000 }), '-'])).toMatchObject({ code: EXIT.refused, out: { code: 'chat' } });
	expect(at.server.calls('editMessageText')).toHaveLength(2);
});

test('ask sends nothing into a group that the running listener does not hear', async () => {
	const at = await machine();
	for (const record of [{ chats: [HOME] }, {}]) {
		await at.heard(record);
		expect(await at.run(at.web, ['ask', '--ref', 'q1', '--yes-no', '-'])).toMatchObject({ code: EXIT['no-listener'], out: { error: 'no-listener', message: expect.stringContaining('restart telegram-agent-ui listen') } });
	}
	expect(at.server.received).toHaveLength(0);
	expect(await at.run(at.plain, ['ask', '--yes-no', '-'])).toMatchObject({ code: 0 });
	await at.heard();
	expect(await at.run(at.web, ['ask', '--ref', 'q1', '--yes-no', '-'])).toMatchObject({ code: 0 });
	expect(at.chats()).toEqual([HOME, GROUP]);
});

test('chat add --here binds the repository to a group, also to one the config has, and info names where it sends', async () => {
	const at = await machine(() => ({}));
	at.server.setAdmin(GROUP);
	expect(await at.run(at.web, ['info'])).toMatchObject({ out: { project: at.web, sendsTo: { chat: HOME } } });
	expect(await at.run(at.plain, ['info'])).toMatchObject({ out: { project: null, sendsTo: { chat: HOME, reason: expect.stringContaining('no git repository') } } });
	const file = () => readFileSync(paths(at.env).configFile, 'utf8');
	const before = file();
	expect(await at.run(at.plain, ['chat', 'add', 'web', String(GROUP), '--here'])).toMatchObject({ code: EXIT.usage });
	expect(file()).toBe(before);
	expect(await at.run(at.web, ['chat', 'add', 'web', String(GROUP), '--here'])).toEqual({ code: 0, out: { chats: { web: GROUP }, project: at.web, next: 'Restart telegram-agent-ui listen' } });
	expect(await at.run(at.web, ['info'])).toMatchObject({ out: { project: at.web, sendsTo: { chat: GROUP, name: 'web' } } });
	expect(await at.run(at.shop, ['send', '-'])).toMatchObject({ out: { chat: HOME } });
	expect(await at.run(at.shop, ['chat', 'add', 'web', String(GROUP)])).toMatchObject({ code: EXIT.refused, out: { code: 'conflict' } });
	expect(await at.run(at.shop, ['chat', 'add', 'shop', String(GROUP), '--here'])).toMatchObject({ code: EXIT.refused, out: { code: 'conflict' } });
	expect(await at.run(at.shop, ['chat', 'add', 'web', String(GROUP), '--here'])).toEqual({ code: 0, out: { chats: { web: GROUP }, project: at.shop } });
	expect(JSON.parse(file()).projects).toEqual({ [at.web]: 'web', [at.shop]: 'web' });
	expect(await at.run(at.shop, ['send', '-'])).toMatchObject({ out: { chat: GROUP } });
});

test('a group with a new id is named with its config key, and a group that is gone with --home', async () => {
	const at = await machine();
	await at.heard();
	const upgraded = { status: 400, description: 'Bad Request: group chat was upgraded to a supergroup chat', migrateTo: -1009 };
	at.server.fail('sendRichMessage', upgraded, upgraded, { status: 403, description: 'Forbidden: bot was kicked from the supergroup chat' }, { status: 400, description: 'Bad Request: chat not found' });
	for (const args of [['send', '-'], ['ask', '--text', '-']]) expect(await at.run(at.web, args)).toMatchObject({ code: EXIT.refused, out: { code: 'server', message: expect.stringMatching(/-1009.*chats\.web/) } });
	for (const args of [['send', '-'], ['ask', '--text', '-']]) expect(await at.run(at.web, args)).toMatchObject({ code: EXIT.refused, out: { code: 'server', message: expect.stringMatching(/--home.*chats\.web/) } });
	expect(at.chats()).toEqual([GROUP, GROUP, GROUP, GROUP]);
});

test('a question of a group that left the config is edited and closed in that group', async () => {
	const at = await machine();
	await at.heard();
	expect(await at.run(at.web, ['ask', '--ref', 'q1', '--yes-no', '-'])).toMatchObject({ code: 0 });
	const file = paths(at.env).configFile;
	const { chats: _chats, projects: _projects, ...left } = JSON.parse(readFileSync(file, 'utf8'));
	writeFileSync(file, JSON.stringify(left));
	expect(await at.run(at.plain, ['edit', '--ref', 'q1', '-'], 'Merge it now?')).toMatchObject({ code: 0 });
	expect(await at.run(at.plain, ['close', 'q1'])).toMatchObject({ code: 0 });
	expect(new Set(at.server.calls('editMessageText').map((call) => call.payload.chat_id))).toEqual(new Set([GROUP]));
});
