import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { choice, message, text } from '../core/builders.ts';
import { isRecord } from '../core/check.ts';
import { renderEdit } from '../core/render.ts';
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
	const put = await views.put({ view: { v: 1, tabs: TABS.map((label) => ({ label, content: { markdown: label }, role: 'option' as const, ...(label === 'Wide' ? { recommended: true as const } : {}) })) }, media: [] });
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
const EMPTY = '\u2060';
const row = (option: string, people = EMPTY) => `<tr><td>${option}</td><td>${people}</td></tr>`;
const said = (text: string) => `<tr><td colspan="2">${text}</td></tr>`;
const b = (text: string) => `<b>${text}</b>`;
const table = (...rows: string[]) => `<table bordered>${rows.join('')}</table>`;
const seats = (...rows: string[]) => ({ markdown: `${QUESTION.markdown}\n\n${table(...rows)}` });
const settled = (text: string, ...rows: string[]) => ({ markdown: `${text}\n\n${rows.length > 0 ? `${table(...rows)}\n\n` : ''}<details><summary>Question</summary>\n\n${QUESTION.markdown}\n\n</details>` });
const WIDE = `${b('Wide')} ⭐`;

function named(g: { server: { setMember(id: number, name: string): void } }) {
	g.server.setMember(DANA, 'Dana');
	g.server.setMember(ELI, 'Eli');
}

test('a question in a group shows each option with the people who picked it, their comments and who has not picked yet', async () => {
	const g = await group();
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view' }), { ref: 'look' }));
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(WIDE), row('Not yet', 'Dana, Eli')));
	expect(g.server.calls('editMessageText')).toEqual([]);
	await g.pick('look', 0, 1, { userId: ELI, name: 'Eli', comment: 'A little less space below' });
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli S')), said('“A little less space below”'), row(WIDE), row('Not yet', 'Dana')));
	expect(await g.opened('look')).toMatchObject({
		picks: [
			{ by: 'Eli S', label: 'Compact', comment: 'A little less space below' },
			{ by: 'Dana', label: 'Not yet' },
		],
	});
	await g.pick('look', 1, 2);
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli S')), said('“A little less space below”'), row(WIDE, b('Dana S'))));
	expect(g.buttons(asked)).toMatchObject([{ text: defaultLabels.view }]);
	expect(g.buttons(asked)[0]).not.toHaveProperty('style');
	await g.pick('look', 0, 3, { comment: 'Same here' });
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), `${b('Dana S')}, ${b('Eli S')}`), said(`${b('Dana S')}: “Same here”`), said(`${b('Eli S')}: “A little less space below”`), row(WIDE)));
	await g.pick('look', 1, 4);
	await g.pick('look', 1, 5, { userId: ELI, name: 'Eli' });
	expect(await g.chat.close('look', { markdown: 'Wide ships.' })).toMatchObject({ kind: 'ok' });
	expect(g.body(asked)).toEqual(settled('Wide ships.', row(b('✓ Wide'), `${b('Dana S')}, ${b('Eli S')}`)));
});

test('without a decider each choice answers, and the last choice of everybody else stays in the outputs', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'open' }));
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(b('Wide'))));
	expect(await g.tap(asked, 0, { user: ELI, name: 'Eli' })).toMatchObject({ kind: 'answered', by: { id: ELI } });
	await g.chat.flush();
	expect(await g.tap(asked, 1, { name: 'Dana' })).toMatchObject({ kind: 'answered', by: { id: DANA } });
	await g.chat.flush();
	const eli = { by: { id: ELI }, answer: { kind: 'choice' as const, index: 0, label: 'Compact' }, at: expect.any(Number) };
	expect(g.delivered).toMatchObject([{ seq: 1, by: { id: ELI } }, { seq: 2, by: { id: DANA } }]);
	expect(g.delivered.map(({ votes }) => votes)).toEqual([undefined, [eli]]);
	const waited = await g.chat.wait('open', { seconds: 0 });
	expect(waited).toMatchObject({ status: 'answered', answer: { label: 'Wide' }, by: { id: DANA } });
	expect(waited.votes).toEqual([eli]);
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli')), row(b('Wide'), b('Dana'))));
	expect(g.buttons(asked).map((button) => button.text)).toEqual(['Compact', '✓ Wide']);

	expect(await g.tap(asked, 0, { user: ELI, name: 'Eli' })).toEqual({ kind: 'stale', reason: 'repeat' });
	expect(await g.tap(asked, 1, { user: ELI, name: 'Eli' })).toMatchObject({ kind: 'answered', seq: 3, by: { id: ELI }, previous: { label: 'Compact' }, votes: [{ by: { id: DANA }, answer: { label: 'Wide' } }] });
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(b('Wide'), `${b('Dana')}, ${b('Eli')}`)));
	const last = await g.tap(asked, 0, { name: 'Dana' });
	expect(last).toMatchObject({ kind: 'answered', by: { id: DANA }, previous: { label: 'Wide' } });
	await g.tap(asked, 0, { user: ELI, name: 'Eli' });
	const third = sentOf(await g.chat.send(choice(QUESTION, PLAIN)));
	await g.tap(third, 0, { user: ELI, name: 'Eli' });
	await g.tap(third, 1, { user: ELI, name: 'Eli' });
	expect(await g.tap(third, 1, { name: 'Dana' })).not.toHaveProperty('previous');
	expect(JSON.stringify([waited, last, g.delivered])).not.toMatch(/Dana|Eli/);
});

test('the settled table marks the option that everybody chose or that the decider chose, and none when equals differ', async () => {
	const g = await group();
	const settle = async (decider: number | undefined, dana: number | undefined, eli: number | undefined) => {
		const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN, decider !== undefined ? { decider } : {})));
		if (dana !== undefined) await g.tap(asked, dana, { name: 'Dana' });
		if (eli !== undefined) await g.tap(asked, eli, { user: ELI, name: 'Eli' });
		await g.chat.close(asked.ref ?? '', { markdown: 'Done.' });
		return g.body(asked);
	};
	expect(await settle(undefined, 1, 1)).toEqual(settled('Done.', row(b('✓ Wide'), `${b('Dana')}, ${b('Eli')}`)));
	expect(await settle(undefined, 1, 0)).toEqual(settled('Done.', row(b('Compact'), b('Eli')), row(b('Wide'), b('Dana'))));
	expect(await settle(DANA, 1, 0)).toEqual(settled('Done.', row(b('✓ Wide'), b('Dana')), row(b('Compact'), b('Eli'))));
	expect(await settle(DANA, undefined, 0)).toEqual(settled('Done.', row(b('Compact'), b('Eli'))));
	expect(await settle(undefined, undefined, undefined)).toEqual(settled('Done.'));

	const marked = async (dana: number, eli: number) => {
		const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN)));
		await g.tap(asked, dana, { name: 'Dana' });
		await g.tap(asked, eli, { user: ELI, name: 'Eli' });
		await g.chat.close(asked.ref ?? '');
		return g.buttons(asked).map((button) => button.text);
	};
	expect(await marked(1, 1)).toEqual(['✓ Wide']);
	expect(await marked(1, 0)).toEqual([]);
});

test('with a decider the choice of anybody else is a vote that can change, and only the decider answers', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view', decider: DANA }), { ref: 'last', meta: { session: 's1' } }));
	expect(await g.pick('last', 0, 1, { userId: ELI, name: 'Eli', comment: 'More air' })).toBe(200);
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli S')), said('“More air”'), row(WIDE)));
	const vote = { by: { id: ELI }, answer: { kind: 'choice' as const, index: 0, label: 'Compact', comment: 'More air' } };
	const pending = await g.chat.wait('last', { seconds: 0 });
	expect(pending).toMatchObject({ status: 'pending' });
	expect(pending.votes).toEqual([{ ...vote, at: expect.any(Number) }]);
	expect(pending).not.toHaveProperty('answer');
	await g.chat.flush();
	expect(g.delivered).toEqual([]);

	expect(await g.pick('last', 1, 2, { userId: ELI, name: 'Eli' })).toBe(200);
	expect(await g.pick('last', 0, 3, { comment: 'Ship it' })).toBe(200);
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Dana S')), said('“Ship it”'), row(WIDE, b('Eli S'))));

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
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli')), row(b('Wide'), b('Dana'))));
});

test('a question that ends without the decider has votes and no answer', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }), { ref: 'left' }));
	await g.tap(asked, 0, { user: ELI, name: 'Eli' });
	await g.chat.close('left', { markdown: 'Dropped.' });
	const waited = await g.chat.wait('left', { seconds: 0 });
	expect(waited).toMatchObject({ status: 'closed', votes: [{ by: { id: ELI } }] });
	expect(waited).not.toHaveProperty('answer');
});

test('after the one answer of a once question nobody is shown as still to pick', async () => {
	const g = await group();
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN, { once: true })));
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(b('Wide')), row('Not yet', 'Dana, Eli')));
	await g.tap(asked, 1, { name: 'Dana' });
	expect(await g.tap(asked, 0, { user: ELI, name: 'Eli' })).toEqual({ kind: 'stale', reason: 'repeat' });
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(b('Wide'), b('Dana'))));
});

test('without a name for everybody, or without an answer about the names, the question goes out and names nobody as still to pick', async () => {
	const g = await group();
	const bare = seats(row(b('Compact')), row(b('Wide')));
	g.server.setMember(DANA, 'Dana');
	expect(g.body(sentOf(await g.chat.send(choice(QUESTION, PLAIN))))).toEqual(bare);
	g.server.setMember(ELI, '\u3164');
	expect(g.body(sentOf(await g.chat.send(choice(QUESTION, PLAIN))))).toEqual(bare);
	g.server.setMember(ELI, 'Eli');
	const release = g.server.stall('getChatMember');
	const started = performance.now();
	expect(g.body(sentOf(await g.chat.send(choice(QUESTION, PLAIN))))).toEqual(bare);
	expect(performance.now() - started).toBeLessThan(10_000);
	release();
});

test('a private chat gets the question as it was written, and nobody is asked for a name', async () => {
	const g = await group({ chat: DANA, allow: [DANA] });
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view' }), { ref: 'own' }));
	expect(g.body(asked)).toEqual(QUESTION);
	expect(await g.pick('own', 1, 1, { comment: 'More air' })).toBe(200);
	expect(g.body(asked)).toEqual(QUESTION);
	expect(g.buttons(asked)).toMatchObject([{ text: '✓ Wide', style: 'success' }]);
	expect(await g.opened('own')).not.toHaveProperty('picks');
	expect(g.server.calls('getChatMember')).toEqual([]);
});

test('names, labels and comments stay plain text in every form of a message and in the view', async () => {
	const g = await group();
	const j = EMPTY;
	const comment = '<b>x</b> ”\n| t.me';
	const shown = async (body: Body) => {
		const asked = sentOf(await g.chat.send(choice(body, [{ label: 'a.b <i>', tab: 'Compact' }, { label: 'Wide', tab: 'Wide' }], { view: g.view, in: 'view' })));
		await g.pick(asked.ref ?? '', 0, 1, { userId: ELI, name: '$x$ @e\n*<b> \u202etail', comment });
		expect((await g.opened(asked.ref ?? '')).picks).toEqual([{ by: '$x$ @e *<b> tail S', label: 'a.b <i>', comment: '<b>x</b> ” | t.me' }]);
		return g.body(asked);
	};
	const html = table(row(b(`a.${j}b &lt;i&gt;`), b(`$${j}x$ @${j}e *&lt;b&gt; tail S`)), said(`“&lt;b&gt;x&lt;/${j}b&gt; ” | t.${j}me”`), row(WIDE));
	expect(await shown({ markdown: 'Which?' })).toEqual({ markdown: `Which?\n\n${html}` });
	expect(await shown({ html: 'Which?' })).toEqual({ html: `Which?\n${html}` });
	const at = { align: 'left', valign: 'middle' };
	const bold = (text: string) => ({ type: 'bold', text });
	expect(await shown({ blocks: [{ type: 'paragraph', text: 'Which?' }] })).toEqual({
		blocks: [
			{ type: 'paragraph', text: 'Which?' },
			{
				type: 'table',
				is_bordered: true,
				cells: [
					[{ text: [bold(`a.${j}b <i>`)], ...at }, { text: [bold(`$${j}x$ @${j}e *<b> tail S`)], ...at }],
					[{ text: [`“<b>x</${j}b> ” | t.${j}me”`], colspan: 2, ...at }],
					[{ text: [bold('Wide'), ' ⭐'], ...at }, { text: j, ...at }],
				],
			},
		],
	});
});

test('three people, four long options and long comments make a table without a word or a name that widens it', async () => {
	const g = await group({ allow: [DANA, ELI, 113] });
	const labels = ['feat/implement-seats-look-for-group-questions', 'A label of many words that wraps in its column', 'Wide', 'None'];
	const asked = sentOf(await g.chat.send(choice(QUESTION, labels.map((label) => ({ label })))));
	await g.tap(asked, 0, { name: 'Maximiliana-Konstanze von Hohenlohe' });
	await g.tap(asked, 0, { user: ELI, name: 'Eli' });
	await g.tap(asked, 3, { user: 113, name: 'Alexander Schmidt' });
	const textOf = (body: unknown) => (isRecord(body) ? String(body.markdown) : '');
	const shown = textOf(g.body(asked));
	const plain = shown.replaceAll(/[\u200b\u2060]/g, '');
	expect(plain).toContain(b('Maximiliana-Konstanze von Hohen…'));
	expect(plain).toContain(b('Alexander Schmidt'));
	expect(plain).toContain(labels[0] ?? '');
	const words = shown.slice(shown.indexOf('<table')).replaceAll(/<[^>]*>/g, ' ').split(/[\s\u200b]/);
	expect(Math.max(...words.map((word) => word.replaceAll(EMPTY, '').length))).toBeLessThanOrEqual(16);

	const viewed = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view' }), { ref: 'long' }));
	await g.pick('long', 0, 1, { comment: 'Less space. '.repeat(100) });
	const line = /colspan="2">(.*?)</.exec(textOf(g.body(viewed)))?.[1] ?? '';
	expect(line).toEndWith('…”');
	expect([...line.replaceAll(EMPTY, '')].length).toBeLessThanOrEqual(202);
});

test('a table that does not fit the message leaves the question, its answer and the mark on the button', async () => {
	const crowd = Array.from({ length: 250 }, (_, index) => 1000 + index);
	const g = await group({ allow: [DANA, ELI, ...crowd] });
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view' }), { ref: 'crowd' }));
	const question = await g.chat.get('crowd');
	if (question?.status !== 'open') throw new Error('unreachable');
	const comment = 'Less space. '.repeat(20);
	const votes = crowd.map((id) => ({ by: { id }, answer: { kind: 'choice' as const, index: 0, label: 'Compact', comment }, at: 1 }));
	const answered = { ...question, status: 'answered' as const, seq: 1, by: { id: DANA }, answer: { kind: 'choice' as const, index: 1, label: 'Wide' }, answeredAt: 1, votes };
	expect(renderEdit(answered, defaultLabels, 'probe_bot').payload).toMatchObject({ message_id: asked.message, rich_message: QUESTION, reply_markup: { inline_keyboard: [[{ text: '✓ Wide', style: 'success' }]] } });
});

test('a table that Telegram refuses is left out, of the question and of its edit', async () => {
	const g = await group();
	const refusal = { status: 400, description: 'Bad Request: RICH_MESSAGE_BLOCKS_TOO_MUCH' };
	g.server.fail('sendRichMessage', refusal);
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'refused' }));
	expect(g.body(asked)).toEqual(QUESTION);
	expect(await g.chat.send(choice(QUESTION, PLAIN), { dryRun: true })).toMatchObject({ kind: 'dry', steps: [{ call: { payload: { rich_message: seats(row(b('Compact')), row(b('Wide'))) } } }] });
	g.server.fail('editMessageText', refusal);
	expect(await g.tap(asked, 1, { name: 'Dana' })).toMatchObject({ kind: 'answered' });
	expect(g.body(asked)).toEqual(QUESTION);
	expect(g.buttons(asked).map((button) => button.text)).toEqual(['Compact', '✓ Wide']);
	expect((await g.chat.get('refused'))?.shown).toEqual({ want: 1, done: 1, failures: 0 });
	g.server.fail('sendRichMessage', refusal, refusal);
	expect(await g.chat.send(choice(QUESTION, PLAIN))).toMatchObject({ kind: 'refused', code: 'server' });
});

test('a question for two people is refused while a listener of an older version runs, since it keeps one choice for everybody', async () => {
	const store = memoryStore();
	const g = await group({ store });
	await store.set('listener', { v: 1, heartbeat: Date.now() });
	expect(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }))).toMatchObject({ kind: 'refused', code: 'no-listener', reason: expect.stringContaining('restart telegram-agent-ui listen') });
	expect(await g.chat.send(choice(QUESTION, PLAIN))).toMatchObject({ kind: 'refused', code: 'no-listener' });
	expect(g.server.calls('sendRichMessage')).toEqual([]);
	expect(await g.chat.send(text(QUESTION))).toMatchObject({ kind: 'ok' });
	await store.set('listener', { v: 1, heartbeat: Date.now(), deciders: true });
	expect(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }))).toMatchObject({ kind: 'ok' });
	expect(await g.chat.send(choice(QUESTION, PLAIN))).toMatchObject({ kind: 'ok' });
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
