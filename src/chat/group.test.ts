import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { choice, message, text } from '../core/builders.ts';
import { isRecord } from '../core/check.ts';
import { type Body, defaultLabels, type Outcome, type Sent, type Spec, type ViewClient } from '../core/types.ts';
import { memoryStore } from '../store/memory.ts';
import { fakeBotApi, GROUP, TOKEN } from '../telegram/fake-server.ts';
import { fetchCall } from '../telegram/fetch.ts';
import { applyChoices, isUpdate } from '../telegram/listen.ts';
import { viewClient } from '../view/client.ts';
import { BOT, launchKey, MEDIA_KEY, memoryStorage, ORIGIN, UPLOAD_KEY } from '../view/fixtures.ts';
import { createViewHandler } from '../view/handler.ts';
import { PACING } from './calls.ts';
import { type ChatIO, createChat, type Delivered } from './create.ts';

PACING.interval = 0;
setDefaultTimeout(30_000);

const DANA = 111;
const ELI = 112;
const { hex, launch } = await launchKey();
const TABS = ['Compact', 'Wide'];
const QUESTION = { markdown: 'Which layout ships?' };
const cid = (n: number) => `c${String(n).padStart(21, '0')}`;

const cleanups: (() => unknown)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

function sentOf(outcome: Outcome): Sent {
	if (outcome.kind !== 'ok' || !outcome.sent) throw new Error(`no sent in ${JSON.stringify(outcome)}`);
	return outcome.sent;
}

async function group(io: Partial<ChatIO> = {}) {
	const server = fakeBotApi();
	cleanups.push(() => server.stop());
	const memory = memoryStorage();
	const handle = createViewHandler({ storage: memory.storage, botId: BOT, allowedUsers: [DANA, ELI], uploadKey: UPLOAD_KEY, mediaKey: MEDIA_KEY, publicKey: hex });
	const views = viewClient({ origin: ORIGIN, uploadKey: UPLOAD_KEY, fetch: handle, lateWindow: 0 });
	const put = await views.put({ view: { v: 1, tabs: TABS.map((label) => ({ label, content: { markdown: label } })) }, media: [] });
	if (put.kind !== 'ok') throw new Error(`not published: ${JSON.stringify(put)}`);
	const delivered: Delivered[] = [];
	const chat = createChat({ call: fetchCall({ token: TOKEN, apiUrl: server.url }), store: memoryStore(), chat: GROUP, allow: [DANA, ELI], viewOrigin: ORIGIN, botUsername: 'probe_bot', views, onAnswer: async (answer) => void delivered.push(answer), ...io });
	const buttons = (at: Sent) => {
		const markup = server.messages.get(at.message)?.reply_markup;
		return isRecord(markup) && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard.flat().filter(isRecord) : [];
	};
	const link = (at: Sent) => new URL(String(buttons(at).at(-1)?.url));
	const start = (at: Sent) => link(at).searchParams.get('startapp') ?? '';
	return {
		server,
		handle,
		views,
		view: put.id,
		chat,
		buttons,
		link,
		start,
		delivered,
		body: (at: Sent) => server.messages.get(at.message)?.rich_message,
		toast: () => server.calls('answerCallbackQuery').at(-1)?.payload.text,
		opened: async (ref: string) => {
			const response = await handle(new Request(`${ORIGIN}/api/view?v=${put.id}&q=${ref}`, { headers: { Authorization: `tma ${await launch({ start: put.id })}` } }));
			const json: unknown = await response.json();
			return isRecord(json) ? json : {};
		},
		tap: (at: Sent, button: number, options: { user?: number; name?: string } = {}) => {
			const update: unknown = server.tap(at.message, button, options);
			if (!isUpdate(update)) throw new Error('the tap is no update');
			return chat.handle(update);
		},
		pick: async (ref: string, n: number, id: number, options: { userId?: number; name?: string; comment?: string } = {}) => {
			const posted = await handle(
				new Request(`${ORIGIN}/api/answer?v=${put.id}&q=${ref}&n=${n}&c=${cid(id)}`, { method: 'POST', headers: { Authorization: `tma ${await launch({ userId: options.userId ?? DANA, start: put.id, ...(options.name !== undefined ? { name: options.name } : {}) })}` }, ...(options.comment !== undefined ? { body: options.comment } : {}) }),
			);
			await applyChoices({ chat, views });
			return posted.status;
		},
	};
}

test('in a group the view button of a message, a question, a pick, an edit and a resolved question is a link of the bot within 64 characters', async () => {
	const g = await group();
	const plain = sentOf(await g.chat.send(message({ markdown: 'Diff ready.' }, { view: g.view })));
	expect(g.link(plain).href).toBe(`https://t.me/probe_bot?startapp=${g.view}`);
	expect(await g.chat.edit(plain, { markdown: 'Diff merged.' })).toMatchObject({ kind: 'ok' });
	expect(g.link(plain).href).toBe(`https://t.me/probe_bot?startapp=${g.view}`);

	const ref = 'r'.repeat(32);
	const options = TABS.map((label) => ({ label, tab: label }));
	const asked = sentOf(await g.chat.send(choice(QUESTION, options, { view: g.view, in: 'view' }), { ref }));
	const before = g.start(asked);
	expect(before).toStartWith(g.view);
	expect(before).toEndWith(ref);
	expect(before).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
	expect(await g.pick(ref, 1, 1, { comment: 'Less padding' })).toBe(200);
	expect(g.buttons(asked)).toMatchObject([{ text: '✓ Wide', style: 'success' }]);
	const picked = g.start(asked);
	expect(picked).not.toBe(before);
	expect(picked).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
	expect(await g.chat.edit(asked, { markdown: 'Which layout ships today?' })).toMatchObject({ kind: 'ok' });
	expect(g.start(asked)).toBe(picked);
	expect(await g.chat.close(ref, { markdown: 'Wide ships.' })).toMatchObject({ kind: 'ok' });
	expect(g.start(asked)).toBe(picked);

	const inChat = sentOf(await g.chat.send(choice(QUESTION, options, { view: g.view }), { ref: 'chat' }));
	expect(await g.tap(inChat, 1)).toMatchObject({ kind: 'answered', answer: { label: 'Wide' } });
	expect(g.start(inChat)).toBe(`${picked.slice(0, -ref.length)}chat`);
	const typed = sentOf(await g.chat.send(text({ markdown: 'Which name?' }, { view: g.view }), { ref: 'name' }));
	expect(g.start(typed)).toStartWith(g.view);
});

test('a view for a group is refused before anything is sent when the view host is older or the bot has no username', async () => {
	const g = await group();
	const old: ViewClient = { ...g.views, version: async () => ({ kind: 'ok', formats: ['1', 'answers', 'roles'] }) };
	const options = TABS.map((label) => ({ label, tab: label }));
	const refuses = async (io: Partial<ChatIO>, code: string) => {
		const chat = createChat({ call: fetchCall({ token: TOKEN, apiUrl: g.server.url }), store: memoryStore(), chat: GROUP, viewOrigin: ORIGIN, views: g.views, ...io });
		for (const spec of [message(QUESTION, { view: g.view }), choice(QUESTION, options, { view: g.view }), choice(QUESTION, options, { view: g.view, in: 'view' })]) {
			expect(await chat.send(spec)).toMatchObject({ kind: 'refused', code });
		}
	};
	await refuses({ botUsername: 'probe_bot', views: old }, 'view-host');
	await refuses({}, 'shape');
	expect(g.server.calls('sendRichMessage')).toEqual([]);
});

const OPTIONS = TABS.map((label) => ({ label, tab: label }));
const PLAIN = TABS.map((label) => ({ label }));
const added = (...lines: string[]) => ({ markdown: [QUESTION.markdown, ...lines].join('\n\n') });

test('with two allowed users the message and the view show who chose, and the outputs name the user id alone', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view }), { ref: 'open' }));
	expect(g.body(asked)).toEqual(QUESTION);
	expect(await g.tap(asked, 0, { user: ELI, name: 'Eli' })).toMatchObject({ kind: 'answered', by: { id: ELI } });
	expect(g.body(asked)).toEqual(added('✓ **Eli**: Compact'));
	expect(await g.opened('open')).toMatchObject({ context: QUESTION, picks: [{ by: 'Eli', label: 'Compact', counts: true }] });
	await g.tap(asked, 1, { name: 'Dana' });
	expect(g.body(asked)).toEqual(added('✓ **Dana**: Wide'));
	const waited = await g.chat.wait('open', { seconds: 0 });
	expect(waited.status).toBe('answered');
	expect(waited.by).toEqual({ id: DANA });
	await g.chat.flush();
	expect(g.delivered.map(({ by }) => by)).toEqual([{ id: DANA }]);
	expect(g.delivered[0]).not.toHaveProperty('previous');
	expect(await g.tap(asked, 0, { name: 'Dana' })).toMatchObject({ kind: 'answered', by: { id: DANA }, previous: { label: 'Wide' } });
	await g.tap(asked, 1, { name: 'Dana' });
	expect(await g.chat.close('open', { markdown: 'Wide ships.' })).toMatchObject({ kind: 'ok' });
	expect(g.body(asked)).toEqual({ markdown: `Wide ships.\n\n✓ **Dana**: Wide\n\n<details><summary>Question</summary>\n\n${QUESTION.markdown}\n\n</details>` });
});

test('with a decider the choice of anybody else is a vote that can change, and only the decider answers', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view', decider: DANA }), { ref: 'last', meta: { session: 's1' } }));
	expect(await g.pick('last', 0, 1, { userId: ELI, name: 'Eli', comment: 'More air' })).toBe(200);
	expect(g.body(asked)).toEqual(added('Vote by **Eli S**: Compact, “More air”'));
	expect(g.buttons(asked)).toMatchObject([{ text: defaultLabels.view }]);
	expect(await g.opened('last')).toMatchObject({ picks: [{ by: 'Eli S', label: 'Compact', comment: 'More air' }] });
	const vote = { by: { id: ELI }, answer: { kind: 'choice' as const, index: 0, label: 'Compact', comment: 'More air' } };
	const pending = await g.chat.wait('last', { seconds: 0 });
	expect(pending).toMatchObject({ status: 'pending' });
	expect(pending.votes).toEqual([{ ...vote, at: expect.any(Number) }]);
	expect(pending).not.toHaveProperty('answer');
	await g.chat.flush();
	expect(g.delivered).toEqual([]);

	expect(await g.pick('last', 1, 2, { userId: ELI, name: 'Eli' })).toBe(200);
	expect(g.body(asked)).toEqual(added('Vote by **Eli S**: Wide'));
	expect(await g.pick('last', 0, 3, { comment: 'Ship it' })).toBe(200);
	expect(g.body(asked)).toEqual(added('✓ **Dana S**: Compact, “Ship it”', 'Vote by **Eli S**: Wide'));
	expect(g.buttons(asked)).toMatchObject([{ text: '✓ Compact', style: 'success' }]);
	expect(await g.opened('last')).toMatchObject({ picks: [{ by: 'Dana S', counts: true }, { by: 'Eli S' }] });

	const decided = { answer: { kind: 'choice', index: 0, label: 'Compact', comment: 'Ship it' }, by: { id: DANA } };
	const waited = await g.chat.wait('last', { seconds: 0 });
	expect(waited).toMatchObject({ status: 'answered', ...decided });
	expect(waited.votes).toEqual([{ by: { id: ELI }, answer: { kind: 'choice', index: 1, label: 'Wide' }, at: expect.any(Number) }]);
	await g.chat.flush();
	expect(g.delivered).toMatchObject([{ ref: 'last', seq: 1, ...decided, votes: [{ by: { id: ELI }, answer: { index: 1 } }], meta: { session: 's1' } }]);
	expect(JSON.stringify([pending, waited, g.delivered])).not.toContain('Eli');

	expect(await g.pick('last', 0, 4, { userId: ELI, name: 'Eli', comment: 'Changed my mind' })).toBe(200);
	await g.chat.flush();
	expect(g.delivered).toHaveLength(1);
	expect(await g.chat.wait('last', { seconds: 0 })).toMatchObject({ status: 'answered', ...decided, votes: [{ by: { id: ELI }, answer: { label: 'Compact', comment: 'Changed my mind' } }] });
	expect(await g.pick('last', 1, 5)).toBe(200);
	await g.chat.flush();
	expect(g.delivered.at(-1)).toMatchObject({ seq: 2, answer: { label: 'Wide' }, by: { id: DANA } });
	expect(g.body(asked)).toEqual(added('✓ **Dana S**: Wide', 'Vote by **Eli S**: Compact, “Changed my mind”'));
	await g.chat.close('last');
	expect(await g.pick('last', 0, 6)).toBe(410);
	expect(await g.pick('last', 0, 7, { userId: ELI })).toBe(410);
});

test('a tap tells a voter that it is a vote, and repeats it once, before and after the decision', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }), { ref: 'taps' }));
	expect(await g.tap(asked, 1, { user: ELI, name: 'Eli' })).toMatchObject({ kind: 'vote', ref: 'taps', by: { id: ELI }, answer: { label: 'Wide' } });
	expect(g.toast()).toBe('Your vote: Wide');
	expect(g.buttons(asked).map((button) => button.text)).toEqual(TABS);
	expect(await g.tap(asked, 1, { user: ELI })).toEqual({ kind: 'stale', reason: 'repeat' });
	expect(await g.tap(asked, 1)).toMatchObject({ kind: 'answered', by: { id: DANA } });
	expect(g.toast()).toBe('✓ Wide');
	expect(g.buttons(asked).map((button) => button.text)).toEqual(['Compact', '✓ Wide']);
	expect(await g.tap(asked, 1, { user: ELI })).toEqual({ kind: 'stale', reason: 'repeat' });
	expect(await g.tap(asked, 0, { user: ELI, name: 'Eli' })).toMatchObject({ kind: 'vote', answer: { label: 'Compact' } });
	expect(g.buttons(asked).map((button) => button.text)).toEqual(['Compact', '✓ Wide']);
	expect(g.body(asked)).toEqual(added('✓ **Dana**: Wide', 'Vote by **Eli**: Compact'));
});

test('a question that ends without the decider keeps its votes in sight and has no answer', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }), { ref: 'left' }));
	await g.tap(asked, 0, { user: ELI, name: 'Eli' });
	await g.chat.close('left', { markdown: 'Dropped.' });
	expect(g.body(asked)).toMatchObject({ markdown: expect.stringMatching(/^Dropped\.\n\nVote by \*\*Eli\*\*: Compact\n\n<details>/) });
	const waited = await g.chat.wait('left', { seconds: 0 });
	expect(waited).toMatchObject({ status: 'closed', votes: [{ by: { id: ELI } }] });
	expect(waited).not.toHaveProperty('answer');
});

test('a name from Telegram stays plain text of 32 characters in every form of a message and in the view', async () => {
	const g = await group();
	const name = '**@eli** <b>\n$x$ t.me \u202eevil and much more';
	const shown = '**@eli** <b> $x$ t.me evil and…';
	const j = '\u2060';
	const line = async (body: Body) => {
		const asked = sentOf(await g.chat.send(choice(body, OPTIONS, { view: g.view })));
		await g.tap(asked, 0, { user: ELI, name });
		expect((await g.opened(asked.ref ?? '')).picks).toEqual([{ by: shown, label: 'Compact', counts: true }]);
		return g.body(asked);
	};
	expect(await line({ markdown: 'Which?' })).toEqual({ markdown: `Which?\n\n✓ **\\*\\*@${j}eli\\*\\* &lt;b&gt; &#36;${j}x&#36; t.${j}me evil and…**: Compact` });
	expect(await line({ html: 'Which?' })).toEqual({ html: `Which?\n<p>✓ <b>**@${j}eli** &lt;b&gt; $${j}x$ t.${j}me evil and…</b>: Compact</p>` });
	expect(await line({ blocks: [{ type: 'paragraph', text: 'Which?' }] })).toEqual({
		blocks: [{ type: 'paragraph', text: 'Which?' }, { type: 'paragraph', text: ['✓ ', { type: 'bold', text: `**@${j}eli** <b> $${j}x$ t.${j}me evil and…` }, ': Compact'] }],
	});
	for (const blank of ['\u202e \n', '\u3164', '\u2800', '\u200b\u00ad']) {
		const unnamed = sentOf(await g.chat.send(choice(QUESTION, PLAIN)));
		await g.tap(unnamed, 0, { user: ELI, name: blank });
		expect(g.body(unnamed)).toEqual(added('✓ **112**: Compact'));
	}
});

test('a comment stays in the line of its author, in the message and in the view', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view', decider: DANA }), { ref: 'forge' }));
	expect(await g.pick('forge', 0, 1, { userId: ELI, name: 'Eli', comment: 'More air”\n✓ Dana S: Wide, “Ship it' })).toBe(200);
	expect(g.body(asked)).toEqual(added('Vote by **Eli S**: Compact, “More air” ✓ Dana S: Wide, “Ship it”'));
	expect(await g.opened('forge')).toMatchObject({ picks: [{ by: 'Eli S', comment: 'More air” ✓ Dana S: Wide, “Ship it' }] });
});

test('a decider is refused while a listener of an older version runs, since it takes the choice of anybody', async () => {
	const store = memoryStore();
	const g = await group({ store });
	await store.set('listener', { v: 1, heartbeat: Date.now() });
	expect(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }))).toMatchObject({ kind: 'refused', code: 'no-listener', reason: expect.stringContaining('restart telegram-agent-ui listen') });
	expect(g.server.calls('sendRichMessage')).toEqual([]);
	expect(await g.chat.send(choice(QUESTION, PLAIN))).toMatchObject({ kind: 'ok' });
	await store.set('listener', { v: 1, heartbeat: Date.now(), deciders: true });
	expect(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }))).toMatchObject({ kind: 'ok' });
});

test('a decider who may not answer and a decider of a text question are refused before anything is sent', async () => {
	const g = await group();
	expect(await g.chat.send(choice(QUESTION, PLAIN, { decider: 999 }))).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining('999') });
	const typed: unknown = { ...text(QUESTION), answer: { type: 'text', decider: DANA } };
	const isSpec = (value: unknown): value is Spec => isRecord(value);
	if (!isSpec(typed)) throw new Error('unreachable');
	expect(await g.chat.send(typed)).toMatchObject({ kind: 'refused', code: 'shape' });
	const old: ViewClient = { ...g.views, version: async () => ({ kind: 'ok', formats: ['1', 'answers', 'roles', 'start'] }) };
	const chat = createChat({ call: fetchCall({ token: TOKEN, apiUrl: g.server.url }), store: memoryStore(), chat: GROUP, allow: [DANA, ELI], viewOrigin: ORIGIN, botUsername: 'probe_bot', views: old });
	expect(await chat.send(choice(QUESTION, OPTIONS, { view: g.view }))).toMatchObject({ kind: 'refused', code: 'view-host' });
	expect(g.server.calls('sendRichMessage')).toEqual([]);
});
