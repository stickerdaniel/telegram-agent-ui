import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { choice, message, text } from '../core/builders.ts';
import { isBody } from '../core/guards.ts';
import type { Body, Outcome, Spec } from '../core/types.ts';
import { memoryStore } from '../store/memory.ts';
import { fakeBotApi, GROUP, TOKEN } from '../telegram/fake-server.ts';
import { fetchCall } from '../telegram/fetch.ts';
import { PACING } from './calls.ts';
import { type ChatIO, createChat } from './create.ts';
import { fakeFiles, fakeViews } from './harness.ts';

PACING.interval = 0;
setDefaultTimeout(30_000);

const DANA = 111;
const ELI = 112;
const BOT = 222;
const STRANGER = 999;
const ORIGIN = 'https://views.example.com';
const VIEW = 'Zr8kQ2vT0mN4xW6yB1cD3e';

const cleanups: (() => unknown)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

function crew(io: Partial<ChatIO> = {}) {
	const server = fakeBotApi();
	cleanups.push(() => server.stop());
	server.setMember(DANA, 'Dana', 'dana_k');
	server.setMember(ELI, 'Eli');
	const store = memoryStore();
	const chat = createChat({ call: fetchCall({ token: TOKEN, apiUrl: server.url }), store, chat: GROUP, allow: [DANA, ELI], botUsername: 'probe_bot', files: fakeFiles().files, ...io });
	const changes = () => server.received.map((call) => call.method).filter((method) => method !== 'getChatMember' && method !== 'getMe');
	return { server, store, chat, changes };
}

const paragraph = (text: unknown): Body => {
	const body: unknown = { blocks: [{ type: 'paragraph', text }] };
	if (!isBody(body)) throw new Error('no body');
	return body;
};
const user = (id: number) => ({ id, is_bot: false, first_name: 'Dana' });
const reasonOf = (outcome: Outcome) => (outcome.kind === 'refused' ? outcome.reason : outcome.kind);

const MENTIONED: [name: string, body: Body][] = [
	['Fadi', { markdown: 'plain @Fadi end' }],
	['effect', { markdown: '@effect/ui' }],
	['Fadi', { markdown: '\\@Fadi' }],
	['Fadi', { markdown: '**@Fadi**' }],
	['Fadi', { markdown: '@Fa**di**' }],
	['Fadi', { markdown: '(@Fadi)' }],
	['Fadi', { markdown: '.@Fadi' }],
	['FADI', { markdown: '@FADI,' }],
	['some_name', { markdown: '@some\\_name' }],
	['Fadi', { markdown: '&#64;Fadi' }],
	['Fadi', { markdown: '/@Fadi' }],
	['Fadi', { markdown: '-@Fadi' }],
	['1Fadi', { markdown: '@1Fadi' }],
	['Fadi', { markdown: '[@Fadi]' }],
	['Fadi', { html: 'plain @Fadi end' }],
	['Fadi', { html: '@Fa<b>di</b>' }],
	['Fadi', { html: '&#64;Fadi' }],
	['Fadi', paragraph('plain @Fadi end')],
	['Fadi', paragraph(['@Fa', { type: 'bold', text: 'di' }])],
];

const NOT_MENTIONED: Body[] = [
	{ markdown: '`@Fadi`' },
	{ markdown: 'Run it:\n\n```sh\nnpm i @effect/ui\n\n@Fadi\n```\nDone.' },
	{ markdown: '1. Install:\n\n    ```sh\n    npm ci\n    ```\n\n2. Import `@effect/ui`.' },
	{ markdown: '1. ```sh\n   npm ci\n   ```\n\nBump `@effect/ui`.' },
	{ markdown: '> ```\n> npm ci\n> ```\n\nBump `@effect/ui`.' },
	{ markdown: '<details>\n<summary>Log</summary>\n```\nnpm ci\n```\n</details>\n\nBump `@effect/ui`.' },
	{ markdown: 'Run ```npm ci``` first.\n\nBump `@effect/ui`.' },
	{ markdown: '- ```\n  npm ci\n  ```\n  Bump `@effect/ui`.' },
	{ markdown: '<pre>\nnpm ci\n</pre>\n\nBump `@effect/ui`.' },
	{ markdown: '<https://example.com/@Fadi> has `@effect/ui`.' },
	{ markdown: 'The app runs at <http://localhost:5173>, <mailto:a@example.com> knows.\nBump `@effect/ui`.' },
	{ markdown: 'See <https://example.com> and <a@example.com>, then `@effect/ui`.' },
	{ markdown: '````md\n```sh\nnpm i @effect/ui\n```\n````' },
	{ markdown: '`Map` was Map<string, User>.\n- `@effect/ui` bumped' },
	{ markdown: 'Import `<Button` from `@effect/ui`, if a < b.' },
	{ markdown: '[@Fadi](https://example.com)' },
	{ markdown: 'a@fadi.de x@Fadi ü@Fadi @ab' },
	{ markdown: `@${'a'.repeat(40)}` },
	{ markdown: '$@Fadi$' },
	{ markdown: '@⁠Fadi' },
	{ markdown: '<code>@Fadi</code> <pre>@Fadi</pre> <a href="https://example.com">@Fadi</a>' },
	{ html: '<code>@Fadi</code>' },
	{ html: '<pre>@Fadi\n`x`</pre>' },
	{ html: '<pre><code class="language-sh">npm i @effect/ui</code></pre>' },
	{ html: '<a href="https://example.com">@Fadi</a>' },
	{ html: 'a@fadi.de x@Fadi @ab @⁠Fadi' },
	{ blocks: [{ type: 'pre', text: '@Fadi' }] },
	paragraph([{ type: 'code', text: '@Fadi' }, ' and ', { type: 'url', text: '@Fadi', url: 'https://example.com' }]),
];

test.each(MENTIONED)('a body that Telegram turns into a mention of @%s is refused before anything goes out: %j', async (name, body) => {
	const g = crew();
	expect(await g.chat.send(message(body))).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining(`would mention a stranger: @${name}. `) });
	expect(g.changes()).toEqual([]);
});

test.each(NOT_MENTIONED.map((body) => [body]))('a body without a mention goes out, and nobody is asked for a username: %j', async (body) => {
	const g = crew();
	expect(reasonOf(await g.chat.send(message(body)))).toBe('ok');
	expect(g.server.calls('getChatMember')).toEqual([]);
});

const HIDDEN: Body[] = [
	{ markdown: 'a \\`@Fadi\\` b' },
	{ markdown: 'one ` two\nthree` @Fadi `four\nfive`' },
	{ markdown: '``x` @Fadi `y`' },
	{ markdown: '```\ncode\n```\n@Fadi' },
	{ markdown: '```\nnever closed\n@Fadi' },
	{ markdown: '- item\n  ```\n@Fadi\n  ```' },
	{ markdown: '1. ```sh\n   npm i\n   ```\n   Ask @Fadi, then run\n   ```sh\n   npm t\n   ```' },
	{ markdown: '- ```\n  npm i\n  ```\n  Ask @Fadi\n  ```\n  npm t\n  ```' },
	{ markdown: '1. Install:\n   ```sh\n   npm i\n    ```\n   Ask @Fadi, then run\n   ```sh\n   npm t\n   ```' },
	{ markdown: 'para\n    ```\n` ``` @Fadi ` z' },
	{ markdown: '- [ ] </details>\n```sh\nAsk @Fadi now\n```' },
	{ markdown: '    ```x\n\nx ``` ` y\n` @Fadi ` z' },
	{ markdown: 'a\n    ~~~ `\n` @Fadi ` z' },
	{ markdown: 'a ` | ` @Fadi ` z\n\n| x |\n| --- |' },
	{ markdown: '`<!--` @Fadi `-->' },
	{ markdown: 'a<!--\n`--> @Fadi `' },
	{ markdown: '`<b x="` @Fadi `">' },
	{ markdown: 'a <b\nx="`"> @Fadi ` z' },
	{ markdown: '<!--\n<code>--> @Fadi</code>' },
	{ markdown: '<code>@Fadi\\</code>' },
	{ markdown: 'a <!--> @Fadi -->' },
	{ markdown: 'a \\\\<b\nx="`"> @Fadi ` z' },
	{ markdown: 'a\n    ~~~ <b\nx="`"> @Fadi ` z' },
	{ markdown: 'a <b x="|`"> @Fadi ` z\n\n| x |\n| --- |' },
	{ markdown: '<code "x>@Fadi</code>' },
	{ markdown: 'a <?`?> @Fadi ` z' },
	{ markdown: '<https://localhost/@Fadi>' },
	{ markdown: '<foo:@Fadi>' },
	{ markdown: '$<https://example.com/$@Fadi>' },
	{ markdown: '<https://example.com/\x02@Fadi>' },
	{ markdown: '\\_@Dana_ now' },
	{ markdown: 'x_@Dana_ now' },
	{ markdown: '<b>\n_@dana_k_ now' },
	{ markdown: `\`x\n_@${'a'.repeat(32)}_` },
	{ markdown: '````md\n```\n@Fadi\n```\n```\n`@Fadi`' },
	{ markdown: '<-@Fadi.example>' },
	{ markdown: String.raw`\<owner:@j\_smith\>` },
	{ markdown: String.raw`\<owner:@dana\_x\>` },
	{ markdown: '.<pre\n\nm</pre> <b\nx="`"> @Fadi ` z' },
	{ markdown: '<!x\n\n`@Fadi`' },
	{ markdown: 'a <https://example.com/`> @Fadi ` z' },
	{ markdown: 'a \\<b x="`"> @Fadi ` z' },
	{ markdown: 'a \\<b x="@Fadi"> z' },
	{ markdown: '[\\<!--](https://example.com) `--> @Fadi `' },
	{ markdown: '[<!--](https://example.com) `--> @Fadi `' },
	{ markdown: 'a `\n\u00a0\n` @Fadi ` z' },
	{ markdown: '<pre\n\n`@Fadi`' },
	{ markdown: '.<pre\n\nm</pre>`\n` @Fadi `' },
	{ markdown: 'a <b x="@Fadi" ->' },
	{ markdown: '<b>Steps</b>\n```sh\n\n```\nAsk @Fadi\n```sh\nnpm t\n```' },
	{ markdown: '| a ` | @Fadi ` |\n| --- | --- |' },
	{ markdown: '<table><tr><td>`@Fadi`</td></tr></table>' },
	{ markdown: '[@Fadi](https://localhost)' },
	{ markdown: '![@Fadi](https://example.com/a.png)' },
	{ markdown: '![](https://example.com/a.png "Photo by @Fadi")' },
	{ markdown: 'x\\&#64;Fadi' },
	{ markdown: '@Fa`di`' },
	{ html: '<a href="tg://user?id=111">@Fadi</a>' },
	{ html: '<p>x</p>@Fadi' },
	{ html: '`@Fadi`' },
	{ blocks: [{ type: 'details', summary: 'Log', blocks: [{ type: 'list', items: [{ blocks: [{ type: 'paragraph', text: '@Fadi' }] }] }] }] },
	{ blocks: [{ type: 'table', cells: [[{ text: '@Fadi', align: 'left', valign: 'top' }]] }] },
	{ blocks: [{ type: 'photo', photo: { type: 'photo', media: 'https://example.com/a.png' }, caption: { text: 'By', credit: '@Fadi' } }] },
];

test.each(HIDDEN.map((body) => [body]))('a mention beside or inside something that only looks like code or a link is refused: %j', async (body) => {
	const g = crew();
	expect(await g.chat.send(message(body))).toMatchObject({ kind: 'refused', code: 'shape' });
	expect(g.changes()).toEqual([]);
});

test('the usernames of users and of the bot pass without case, in every form and beside markup', async () => {
	const g = crew();
	const bodies: Body[] = [
		{ markdown: 'Hi @dana_k, **@DANA_K** @dana\\_k, _@dana_k_, __@dana_k__ and @Probe_Bot.' },
		{ markdown: '| Who | What |\n| --- | --- |\n| @dana_k | [`@effect/ui`](https://example.com/@effect/ui) |' },
		{ html: '<table><tr><td>@dana_k</td><td>on call</td></tr></table>@dana_k<br>next' },
		{ blocks: [{ type: 'paragraph', text: '@dana_k' }, { type: 'paragraph', text: 'on call' }] },
	];
	for (const body of bodies) expect(reasonOf(await g.chat.send(message(body)))).toBe('ok');
	const unnamed = createChat({ call: fetchCall({ token: TOKEN, apiUrl: g.server.url }), store: memoryStore(), chat: GROUP, allow: [DANA, ELI] });
	expect(reasonOf(await unnamed.send(message({ markdown: '@probe_bot' })))).toBe('ok');
});

test('a mention by id and a mention block pass for users and the bot, and for nobody else', async () => {
	const g = crew();
	const byId = (id: number): Body[] => [{ markdown: `[Dana](tg://user?id=${id})` }, { html: `<a href="tg://user?id=${id}">Dana</a>` }, paragraph({ type: 'text_mention', text: 'Dana', user: user(id) }), paragraph({ type: 'url', text: 'Dana', url: `tg://user?id=${id}` })];
	for (const id of [ELI, BOT]) for (const body of byId(id)) expect(reasonOf(await g.chat.send(message(body)))).toBe('ok');
	const sent = g.changes().length;
	for (const body of byId(STRANGER)) expect(await g.chat.send(message(body))).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining('the user id 999') });
	for (const markdown of ['[Dana][d]\n\n[d]: tg://user?id=999', '[Dana](TG:user?id=999)', '[Dana](tg&#58;//user?id=999)']) expect(await g.chat.send(message({ markdown }))).toMatchObject({ kind: 'refused', code: 'shape' });
	const block = (username: string) => message(paragraph({ type: 'mention', text: 'Dana', username }));
	expect(await g.chat.send(block('fadi'))).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining('@fadi') });
	expect(g.changes()).toHaveLength(sent);
	expect(reasonOf(await g.chat.send(block('Dana_K')))).toBe('ok');
	expect(reasonOf(await g.chat.send(message({ markdown: '`tg://user?id=999`' })))).toBe('ok');
});

test('a refused question leaves no view context and no stored question, and a dry run, an edit, a close and a caption are refused alike', async () => {
	const { views, writes } = fakeViews();
	const g = crew({ views: { ...views, version: async () => ({ kind: 'ok', formats: ['start', 'picks', 'answers'] }) }, viewOrigin: ORIGIN });
	const refusal = { kind: 'refused', code: 'shape', reason: expect.stringContaining('@Fadi') };
	const options = [{ label: 'Compact' }, { label: 'Wide' }];
	const asked: Spec[] = [choice({ markdown: 'Does @Fadi agree?' }, options, { view: VIEW }), text({ markdown: 'Does @Fadi agree?' })];
	for (const spec of asked) for (const dryRun of [true, false]) expect(await g.chat.send(spec, { ref: 'agree', dryRun })).toMatchObject(refusal);
	const file = { path: '/shots/after.png', caption: 'By `@Fadi`' };
	for (const dryRun of [true, false]) expect(await g.chat.send(message({ markdown: 'Done.' }, { attach: [file] }), { dryRun })).toMatchObject({ ...refusal, reason: expect.stringContaining('A caption takes no code') });
	expect(writes).toEqual([]);
	expect(await g.store.list('')).toEqual([]);
	expect(g.changes()).toEqual([]);

	const plain = await g.chat.send(message({ markdown: 'Done.' }));
	const question = await g.chat.send(choice({ markdown: 'Which layout ships?' }, options), { ref: 'layout' });
	if (plain.kind !== 'ok' || !plain.sent || question.kind !== 'ok' || !question.sent) throw new Error('not sent');
	const before = g.changes().length;
	for (const sent of [plain.sent, question.sent]) expect(await g.chat.edit(sent, { markdown: 'Ask @Fadi.' })).toMatchObject(refusal);
	expect(await g.chat.close('layout', { markdown: '@Fadi chose Wide.' })).toMatchObject(refusal);
	expect(g.changes()).toHaveLength(before);
	expect(await g.chat.get('layout')).toMatchObject({ status: 'open', spec: { body: { markdown: 'Which layout ships?' } } });
	expect(await g.chat.close('layout', { markdown: '@dana_k chose Wide.' })).toMatchObject({ kind: 'ok' });
});

test('a result that lets a name out of the code of the question is refused, and the question stays open', async () => {
	const g = crew();
	const body = { markdown: 'Run this?\n\n```\nnpm i @effect/ui\n```' };
	expect(await g.chat.send(choice(body, [{ label: 'Yes' }, { label: 'No' }]), { ref: 'run' })).toMatchObject({ kind: 'ok' });
	const before = g.changes().length;
	expect(await g.chat.close('run', { markdown: 'Done:\n\n```\nnpm ci\n``` ok' })).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringMatching(/@effect.*A close without a result works/) });
	expect(g.changes()).toHaveLength(before);
	expect(await g.chat.get('run')).toMatchObject({ status: 'open' });
	expect(await g.chat.close('run', { markdown: 'Done:\n\n```\nnpm ci\n```' })).toMatchObject({ kind: 'ok' });
});

test('the refusal names the unknown names, the usernames that work, and what to write instead', async () => {
	const g = crew();
	const instead = 'a person without a username by the user id, one of 111, 112: [Dana](tg://user?id=111) in Markdown, <a href="tg://user?id=111">Dana</a> in HTML. Write a package name and anything else that is no person as code';
	expect(reasonOf(await g.chat.send(message({ markdown: '@Dana built @effect/ui' })))).toBe(`the message would mention a stranger: @Dana, @effect. The usernames that work here are @dana_k, @probe_bot. Mention ${instead}`);
	g.server.fail('getChatMember', { status: 400 });
	expect(await g.chat.send(message({ markdown: '@Dana' }))).toEqual({ kind: 'refused', code: 'server', reason: expect.stringMatching(/^the message would mention @Dana, and Telegram did not say who user 11[12] is, so this may be a stranger\. Mention a person/) });
	expect(g.changes()).toEqual([]);
});

test('a message is refused when Telegram stays silent about the people or the bot', async () => {
	const g = crew();
	const releases = [g.server.stall('getChatMember'), g.server.stall('getMe')];
	const started = performance.now();
	expect(await g.chat.send(message({ markdown: '@dana_k' }))).toMatchObject({ kind: 'refused', code: 'server', reason: expect.stringContaining('did not say who user 111, user 112 is') });
	expect(await g.chat.send(message({ markdown: `[Bot](tg://user?id=${BOT})` }))).toMatchObject({ kind: 'refused', code: 'server', reason: expect.stringContaining('did not say who the bot is') });
	expect(performance.now() - started).toBeLessThan(10_000);
	expect(reasonOf(await g.chat.send(message({ markdown: '@probe_bot' })))).toBe('ok');
	for (const release of releases) release();
});

test('a private chat sends every name as it was written, and asks for nobody', async () => {
	const g = crew({ chat: DANA, allow: [DANA] });
	expect(reasonOf(await g.chat.send(message({ markdown: '@Fadi [Dana](tg://user?id=999)' }, { attach: [{ path: '/a.png', caption: '@Fadi' }] })))).toBe('ok');
	expect(g.server.calls('getChatMember')).toEqual([]);
});
