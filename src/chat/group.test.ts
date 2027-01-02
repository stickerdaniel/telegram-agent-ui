import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { choice, message, text } from '../core/builders.ts';
import { isRecord } from '../core/check.ts';
import { renderEdit } from '../core/render.ts';
import { type Body, defaultLabels, type Outcome, type Sent, type Spec, type StoredView, type ViewClient } from '../core/types.ts';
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

async function group(io: Partial<ChatIO> = {}, tabs: StoredView['tabs'] = TABS.map((label) => ({ label, content: { markdown: label }, role: 'option' as const, ...(label === 'Wide' ? { recommended: true as const } : {}) }))) {
	const server = fakeBotApi();
	cleanups.push(() => server.stop());
	const memory = memoryStorage();
	const handle = createViewHandler({ storage: memory.storage, botId: BOT, allowedUsers: [DANA, ELI], uploadKey: UPLOAD_KEY, mediaKey: MEDIA_KEY, publicKey: hex });
	const views = viewClient({ origin: ORIGIN, uploadKey: UPLOAD_KEY, fetch: handle, lateWindow: 0 });
	const put = await views.put({ view: { v: 1, tabs }, media: [] });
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
		opened: async (ref: string, userId = DANA) => {
			const response = await handle(new Request(`${ORIGIN}/api/view?v=${put.id}&q=${ref}`, { headers: { Authorization: `tma ${await launch({ start: put.id, userId })}` } }));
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
const b = (text: string) => `<b>${text}</b>`;
const wants = (name: string, change: string) => `<tr><td colspan="2">${b(`${name} wants changes:`)} “${change}”</td></tr>`;
const table = (...rows: string[]) => `<table bordered>${rows.join('')}</table>`;
const seats = (...rows: string[]) => ({ markdown: `${QUESTION.markdown}\n\n${table(...rows)}` });
const settled = (text: string, ...rows: string[]) => ({ markdown: `${text}\n\n${rows.length > 0 ? `${table(...rows)}\n\n` : ''}<details><summary>Question</summary>\n\n${QUESTION.markdown}\n\n</details>` });
const WIDE = `${b('Wide')} ⭐`;

function named(g: { server: { setMember(id: number, name: string): void } }) {
	g.server.setMember(DANA, 'Dana');
	g.server.setMember(ELI, 'Eli');
}

test('a question in a group shows each option with the people who picked it, the changes they want and who has not picked yet', async () => {
	const g = await group();
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view' }), { ref: 'look' }));
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(WIDE), row('Not yet', 'Dana, Eli')));
	expect(g.server.calls('editMessageText')).toEqual([]);
	await g.pick('look', 0, 1, { userId: ELI, name: 'Eli', comment: 'A little less space below' });
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli S')), wants('Eli S', 'A little less space below'), row(WIDE), row('Not yet', 'Dana')));
	expect(await g.opened('look')).toMatchObject({
		picks: [
			{ by: 'Eli S', label: 'Compact', comment: 'A little less space below' },
			{ by: 'Dana', label: 'Not yet' },
		],
	});
	await g.pick('look', 1, 2);
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli S')), wants('Eli S', 'A little less space below'), row(WIDE, b('Dana S'))));
	expect(g.buttons(asked)).toMatchObject([{ text: defaultLabels.view }]);
	expect(g.buttons(asked)[0]).not.toHaveProperty('style');
	await g.pick('look', 0, 3, { comment: 'Same here' });
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), `${b('Dana S')}, ${b('Eli S')}`), wants('Dana S', 'Same here'), wants('Eli S', 'A little less space below'), row(WIDE)));
	await g.pick('look', 1, 4);
	await g.pick('look', 1, 5, { userId: ELI, name: 'Eli' });
	expect(await g.chat.close('look', { markdown: 'Wide ships.' })).toMatchObject({ kind: 'ok' });
	expect(g.body(asked)).toEqual(settled('Wide ships.', row(b('✓ Wide'), `${b('Dana S')}, ${b('Eli S')}`)));
});

test('a question with buttons on its message can also be picked in its view, and both show the last pick', async () => {
	const g = await group();
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view }), { ref: 'both' }));
	expect(g.buttons(asked)).toMatchObject([{ text: 'Compact' }, { text: 'Wide' }, { text: defaultLabels.view }]);
	expect(await g.opened('both')).toMatchObject({ choice: { options: [{ index: 0, tab: 'Compact' }, { index: 1, tab: 'Wide' }] } });
	expect(await g.pick('both', 1, 1, { comment: 'Less padding' })).toBe(200);
	expect(g.buttons(asked)).toMatchObject([{ text: 'Compact' }, { text: '✓ Wide', style: 'success' }, { text: defaultLabels.view }]);
	expect(await g.chat.wait('both', { seconds: 0 })).toMatchObject({ status: 'answered', answer: { label: 'Wide', comment: 'Less padding' }, by: { id: DANA } });
	expect(await g.tap(asked, 0, { name: 'Dana' })).toMatchObject({ kind: 'answered', answer: { label: 'Compact' } });
	expect(await g.opened('both')).toMatchObject({ picks: [{ label: 'Compact' }, { by: 'Eli', label: 'Not yet' }] });
	expect(await g.chat.close('both')).toMatchObject({ kind: 'ok' });
	expect(await g.opened('both')).toMatchObject({ choice: { closed: true } });
	expect(await g.pick('both', 1, 2)).toBe(410);
	expect(await g.pick('both', 1, 3, { userId: ELI })).toBe(410);
	expect(await g.tap(asked, 1, { name: 'Dana' })).toMatchObject({ kind: 'answered', answer: { label: 'Wide' }, previous: { label: 'Compact' } });
	expect((await g.opened('both')).choice).not.toHaveProperty('closed');
	expect(await g.pick('both', 0, 4, { userId: ELI })).toBe(200);
});

test('a view with one option beside a comparison takes the pick of that option, and the message takes the one without a tab', async () => {
	const g = await group({}, [
		{ label: 'Build it', content: { markdown: 'New' }, role: 'option', recommended: true },
		{ label: 'Before', content: { markdown: 'Old' }, role: 'comparison' },
	]);
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, [{ label: 'Build it', tab: 'Build it' }, { label: 'Change it' }], { view: g.view }), { ref: 'hero' }));
	expect(await g.opened('hero')).toMatchObject({ choice: { options: [{ index: 0, tab: 'Build it' }] } });
	expect(await g.pick('hero', 0, 1, { comment: 'Smaller letters' })).toBe(200);
	expect(await g.chat.wait('hero', { seconds: 0 })).toMatchObject({ status: 'answered', answer: { label: 'Build it', comment: 'Smaller letters' } });
	expect(await g.pick('hero', 1, 2)).toBe(400);
	expect(await g.tap(asked, 1)).toMatchObject({ kind: 'answered', answer: { label: 'Change it' } });
});

test('a view host that refuses the options of a question still gets its text, and the buttons of the message answer it', async () => {
	const g = await group();
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, [...OPTIONS].reverse(), { view: g.view }), { ref: 'order' }));
	const opened = await g.opened('order');
	expect(opened).toMatchObject({ context: QUESTION, picks: [{ by: 'Dana' }, { by: 'Eli' }] });
	expect(opened).not.toHaveProperty('choice');
	expect(await g.tap(asked, 0)).toMatchObject({ kind: 'answered', answer: { label: 'Wide' } });
});

test('the button of the recommended option is blue from the first message on, until somebody picks', async () => {
	const g = await group();
	named(g);
	const byView = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view }), { ref: 'tabs' }));
	expect(g.buttons(byView)).toMatchObject([{ text: 'Compact' }, { text: 'Wide', style: 'primary' }, { text: defaultLabels.view }]);
	expect(g.buttons(byView)[0]).not.toHaveProperty('style');
	expect(g.server.calls('editMessageText')).toEqual([]);
	const byOption = sentOf(await g.chat.send(choice(QUESTION, [{ ...OPTIONS[0]!, recommended: true }, OPTIONS[1]!], { view: g.view }), { ref: 'own' }));
	expect(g.buttons(byOption)[0]).toMatchObject({ text: 'Compact', style: 'primary' });
	expect(g.body(byOption)).toEqual(seats(row(`${b('Compact')} ⭐`), row(b('Wide')), row('Not yet', 'Dana, Eli')));
	await g.tap(byView, 0, { name: 'Dana' });
	await g.chat.flush();
	expect(g.buttons(byView)).toMatchObject([{ text: '✓ Compact', style: 'success' }, { text: 'Wide' }, {}]);
	expect(g.buttons(byView)[1]).not.toHaveProperty('style');
	expect(await g.chat.send(choice(QUESTION, OPTIONS.map((option) => ({ ...option, recommended: true })), { view: g.view }))).toMatchObject({ kind: 'refused', code: 'shape' });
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
	expect(await marked(1, 1)).toEqual(['Compact', '✓ Wide']);
	expect(await marked(1, 0)).toEqual([]);
});

test('with a decider the choice of anybody else is a vote that can change, and only the decider answers', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view', decider: DANA }), { ref: 'last', meta: { session: 's1' } }));
	expect(await g.pick('last', 0, 1, { userId: ELI, name: 'Eli', comment: 'More air' })).toBe(200);
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli S')), wants('Eli S', 'More air'), row(WIDE)));
	const vote = { by: { id: ELI }, answer: { kind: 'choice' as const, index: 0, label: 'Compact', comment: 'More air' } };
	const pending = await g.chat.wait('last', { seconds: 0 });
	expect(pending).toMatchObject({ status: 'pending' });
	expect(pending.votes).toEqual([{ ...vote, at: expect.any(Number) }]);
	expect(pending).not.toHaveProperty('answer');
	await g.chat.flush();
	expect(g.delivered).toEqual([]);

	expect(await g.pick('last', 1, 2, { userId: ELI, name: 'Eli' })).toBe(200);
	expect(await g.pick('last', 0, 3, { comment: 'Ship it' })).toBe(200);
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Dana S')), wants('Dana S', 'Ship it'), row(WIDE, b('Eli S'))));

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

test('the answer named at the close settles a group whose picks differ', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'split' }));
	await g.tap(asked, 1, { name: 'Dana' });
	await g.tap(asked, 0, { user: ELI, name: 'Eli' });
	expect(await g.chat.close('split', { markdown: 'Wide ships.' }, { answer: 'Wide' })).toMatchObject({ kind: 'ok' });
	expect(g.body(asked)).toEqual(settled('Wide ships.', row(b('✓ Wide'), b('Dana')), row(b('Compact'), b('Eli'))));
	expect(g.buttons(asked)).toMatchObject([{ text: '✓ Wide', style: 'success' }]);
	expect(await g.chat.close('split', undefined, { answer: '' })).toMatchObject({ kind: 'refused', code: 'shape' });
});

test('after a close a tap of somebody without a pick changes nothing', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'mine' }));
	await g.tap(asked, 1, { name: 'Dana' });
	await g.chat.close('mine');
	expect(await g.tap(asked, 0, { user: ELI, name: 'Eli' })).toEqual({ kind: 'stale', reason: 'closed' });
	expect(g.toast()).toBe(defaultLabels.closed);
	expect(g.buttons(asked)).toMatchObject([{ text: 'Compact' }, { text: '✓ Wide', style: 'success' }]);
});

test.each(['a tap', 'a second close'])('once nobody receives a correction any more, %s leaves the pick alone on the message', async (what) => {
	const store = memoryStore();
	const g = await group({ store });
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'gone' }));
	await g.tap(asked, 1, { name: 'Dana' });
	await g.chat.close('gone');
	const silent = createChat({ call: fetchCall({ token: TOKEN, apiUrl: g.server.url }), store, chat: GROUP, allow: [DANA, ELI] });
	if (what === 'a tap') {
		const update: unknown = g.server.tap(asked.message, 0, { name: 'Dana' });
		if (!isUpdate(update)) throw new Error('the tap is no update');
		expect(await silent.handle(update)).toEqual({ kind: 'stale', reason: 'closed' });
	} else await silent.close('gone');
	expect(g.buttons(asked)).toMatchObject([{ text: '✓ Wide', style: 'success' }]);
	expect(g.buttons(asked)).toHaveLength(1);
	expect(await silent.wait('gone', { seconds: 0 })).toMatchObject({ status: 'closed', answer: { label: 'Wide' } });
});

test('after a close each person in a group corrects only the own pick, and the others keep theirs', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'fixed' }));
	await g.tap(asked, 1, { name: 'Dana' });
	await g.tap(asked, 1, { user: ELI, name: 'Eli' });
	await g.chat.close('fixed', { markdown: 'Wide ships.' });
	expect(g.buttons(asked)).toMatchObject([{ text: 'Compact' }, { text: '✓ Wide', style: 'success' }]);
	expect(await g.tap(asked, 0, { name: 'Dana' })).toMatchObject({ kind: 'answered', answer: { label: 'Compact' }, previous: { label: 'Wide' }, by: { id: DANA }, votes: [{ by: { id: ELI }, answer: { label: 'Wide' } }] });
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Dana')), row(b('Wide'), b('Eli'))));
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
	expect((await g.opened('own')).picks).toEqual([{ label: 'Wide', comment: 'More air', own: true }]);
	expect(await g.opened('own', ELI)).not.toHaveProperty('picks');
	expect(g.server.calls('getChatMember')).toEqual([]);
});

test('each person of a group finds their own choice marked in the closed question', async () => {
	const g = await group();
	named(g);
	await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view' }), { ref: 'look' });
	await g.pick('look', 1, 1, { comment: 'More air' });
	await g.pick('look', 0, 2, { userId: ELI, name: 'Eli' });
	expect(await g.chat.close('look', { markdown: 'Wide ships.' })).toMatchObject({ kind: 'ok' });
	const [dana, eli] = [{ by: 'Dana S', label: 'Wide', comment: 'More air' }, { by: 'Eli S', label: 'Compact' }];
	expect(await g.opened('look')).toMatchObject({ choice: { closed: true }, picks: [{ ...dana, own: true }, eli] });
	expect((await g.opened('look', ELI)).picks).toEqual([dana, { ...eli, own: true }]);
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
	const html = table(row(b(`a.${j}b &lt;i&gt;`), b(`$${j}x$ @${j}e *&lt;b&gt; tail S`)), wants(`$${j}x$ @${j}e *&lt;b&gt; tail S`, `&lt;b&gt;x&lt;/${j}b&gt; ” | t.${j}me`), row(WIDE));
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
					[{ text: [bold(`$${j}x$ @${j}e *<b> tail S wants changes:`), ` “<b>x</${j}b> ” | t.${j}me”`], colspan: 2, ...at }],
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
	const line = /wants changes:<\/b> (“.*?)</.exec(textOf(g.body(viewed)))?.[1] ?? '';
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

test('a choice entered for a person counts like their pick, and the table and every output say that it was entered', async () => {
	const g = await group();
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }), { ref: 'agreed' }));
	expect(await g.chat.pick('agreed', { label: 'Compact', user: ELI, comment: ' More air ' })).toEqual({ kind: 'ok', sent: asked, ref: 'agreed', status: 'pending', warnings: [] });
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli 💬')), wants('Eli 💬', 'More air'), row(b('Wide')), row('Not yet', 'Dana')));
	const vote = { by: { id: ELI }, answer: { kind: 'choice' as const, index: 0, label: 'Compact', comment: 'More air', entered: true as const }, at: expect.any(Number) };
	expect((await g.chat.wait('agreed', { seconds: 0 })).votes).toEqual([vote]);

	expect(await g.chat.pick('agreed', { label: 'Compact', user: DANA, comment: 'Same' })).toMatchObject({ kind: 'ok', status: 'answered' });
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), `${b('Dana 💬')}, ${b('Eli 💬')}`), wants('Dana 💬', 'Same'), wants('Eli 💬', 'More air'), row(b('Wide'))));
	expect(g.buttons(asked).map((button) => button.text)).toEqual(['✓ Compact', 'Wide']);
	await g.chat.flush();
	expect(g.delivered).toEqual([{ kind: 'answered', ref: 'agreed', seq: 1, answer: { kind: 'choice', index: 0, label: 'Compact', comment: 'Same', entered: true }, by: { id: DANA }, at: expect.any(Number), votes: [vote], delivery: 'agreed:1' }]);

	const edits = g.server.calls('editMessageText').length;
	expect(await g.chat.pick('agreed', { label: 'Compact', user: DANA, comment: 'Same' })).toMatchObject({ kind: 'ok', status: 'answered' });
	await g.chat.flush();
	expect([g.server.calls('editMessageText').length, g.delivered.length]).toEqual([edits, 1]);

	expect(await g.tap(asked, 0, { user: ELI, name: 'Eli' })).toEqual({ kind: 'vote', ref: 'agreed', by: { id: ELI }, answer: { kind: 'choice', index: 0, label: 'Compact' }, at: expect.any(Number) });
	expect(await g.tap(asked, 0, { name: 'Dana' })).toMatchObject({ kind: 'answered', seq: 2, answer: { kind: 'choice', index: 0, label: 'Compact' } });
	const waited = await g.chat.wait('agreed', { seconds: 0 });
	expect(JSON.stringify([waited.answer, waited.votes])).not.toContain('entered');
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), `${b('Dana')}, ${b('Eli')}`), row(b('Wide'))));
	await g.chat.pick('agreed', { label: 'Compact', user: ELI, comment: 'Cleaner' });
	expect(JSON.stringify((await g.chat.wait('agreed', { seconds: 0 })).votes)).not.toMatch(/entered|Cleaner/);
	expect(await g.chat.unpick('agreed', { user: ELI })).toMatchObject({ kind: 'refused', code: 'shape' });
});

test('a person whose name holds the mark looks like a person who tapped', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN)));
	await g.tap(asked, 0, { user: ELI, name: 'Eli 💬' });
	await g.tap(asked, 1, { name: '💬' });
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli')), row(b('Wide'), b(String(DANA)))));
});

test('an entered choice shows in the view with its mark and its comment until the person picks there, and a closed table keeps the mark', async () => {
	const g = await group();
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view' }), { ref: 'seen' }));
	expect(await g.chat.pick('seen', { label: 'Wide', user: ELI, comment: 'Cleaner' })).toMatchObject({ kind: 'ok', status: 'answered' });
	expect((await g.opened('seen')).picks).toEqual([
		{ by: 'Eli 💬', label: 'Wide', comment: 'Cleaner' },
		{ by: 'Dana', label: 'Not yet', own: true },
	]);
	await g.pick('seen', 1, 1, { userId: ELI, name: 'Eli', comment: 'Cleaner' });
	expect((await g.opened('seen')).picks).toEqual([
		{ by: 'Eli S', label: 'Wide', comment: 'Cleaner' },
		{ by: 'Dana', label: 'Not yet', own: true },
	]);
	await g.chat.pick('seen', { label: 'Wide', user: DANA });
	await g.chat.close('seen', { markdown: 'Wide ships.' });
	expect(g.body(asked)).toEqual(settled('Wide ships.', row(b('✓ Wide'), `${b('Dana 💬')}, ${b('Eli S')}`)));
});

test('the name of an entered choice comes from the question, else from Telegram within its limit, else it is the id', async () => {
	const g = await group();
	const shownFor = async (ref: string, user: number) => {
		await g.chat.pick(ref, { label: 'Wide', user });
		const question = await g.chat.get(ref);
		return question?.status === 'answered' ? question.by : undefined;
	};
	const tapped = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'tapped' }));
	await g.tap(tapped, 0, { user: ELI, name: 'Eli from the tap' });
	const requests = () => g.server.calls('getChatMember').length;
	const before = requests();
	expect(await shownFor('tapped', ELI)).toEqual({ id: ELI, name: 'Eli from the tap' });
	expect(requests()).toBe(before);

	await g.chat.send(choice(QUESTION, PLAIN), { ref: 'fetched' });
	g.server.setMember(ELI, 'Eli');
	expect(await shownFor('fetched', ELI)).toEqual({ id: ELI, name: 'Eli' });
	expect(await shownFor('fetched', DANA)).toEqual({ id: DANA });

	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'stalled' }));
	const release = g.server.stall('getChatMember');
	const started = performance.now();
	expect(await shownFor('stalled', ELI)).toEqual({ id: ELI });
	expect(performance.now() - started).toBeLessThan(10_000);
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(b('Wide'), b(`${ELI} 💬`))));
	release();
});

test('a choice that cannot be entered or taken out is refused with its reason, and nothing changes', async () => {
	const clock = { now: Date.now() };
	const g = await group({ now: () => clock.now });
	const send = async (ref: string, spec: Spec, options = {}) => sentOf(await g.chat.send(spec, { ref, ...options }));
	await send('open', choice(QUESTION, PLAIN));
	await send('typed', text(QUESTION));
	await send('closed', choice(QUESTION, PLAIN));
	await g.chat.pick('closed', { label: 'Wide', user: ELI });
	await g.chat.close('closed');
	await send('expired', choice(QUESTION, PLAIN), { expiresAt: clock.now + 1_000 });
	await g.chat.pick('expired', { label: 'Wide', user: ELI });
	const once = await send('once', choice(QUESTION, PLAIN, { once: true }));
	await g.tap(once, 0, { name: 'Dana' });
	g.server.fail('sendRichMessage', { status: 502 });
	await g.chat.send(choice(QUESTION, PLAIN), { ref: 'lost' });
	clock.now += 1_000;

	const refs = ['open', 'typed', 'closed', 'expired', 'once', 'lost'];
	const state = async () => JSON.stringify([await Promise.all(refs.map((ref) => g.chat.get(ref))), g.server.calls('editMessageText').length]);
	const before = await state();
	const cases: [string, string, number | undefined, string, string][] = [
		['nosuch', 'Wide', ELI, 'unknown-ref', 'nosuch'],
		['typed', 'Wide', ELI, 'shape', 'text answer'],
		['closed', 'Compact', ELI, 'closed', 'is closed'],
		['expired', 'Compact', ELI, 'closed', 'is closed'],
		['lost', 'Wide', ELI, 'unconfirmed-message', 'no message'],
		['open', 'Wide', 113, 'forbidden', '111, 112'],
		['open', 'Wide', undefined, 'shape', '111, 112'],
		['open', 'wide', ELI, 'shape', '"Compact", "Wide"'],
		['once', 'Wide', ELI, 'closed', 'one answer'],
	];
	for (const [ref, label, user, code, reason] of cases) {
		const at = user !== undefined ? { user } : {};
		expect(await g.chat.pick(ref, { label, ...at }), `pick ${ref}`).toMatchObject({ kind: 'refused', code, reason: expect.stringContaining(reason) });
		if (label === 'wide' || ref === 'once') continue;
		expect(await g.chat.unpick(ref, at), `unpick ${ref}`).toMatchObject({ kind: 'refused', code });
	}
	for (const comment of [' ', 'x'.repeat(2_001)]) expect(await g.chat.pick('open', { label: 'Wide', user: ELI, comment })).toMatchObject({ kind: 'refused', code: 'shape' });
	expect(await g.chat.unpick('once', { user: DANA })).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining('stays') });
	expect(await g.chat.unpick('open', { user: ELI })).toMatchObject({ kind: 'refused', code: 'shape' });
	expect(await state()).toBe(before);
});

test('an entered choice of a once question ends it, and taking it out opens it again', async () => {
	const g = await group();
	named(g);
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN, { once: true }), { ref: 'single' }));
	await g.chat.pick('single', { label: 'Wide', user: ELI });
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(b('Wide'), b('Eli 💬'))));
	expect(await g.tap(asked, 0, { name: 'Dana' })).toEqual({ kind: 'stale', reason: 'repeat' });
	expect(await g.chat.unpick('single', { user: ELI })).toMatchObject({ kind: 'ok', status: 'pending' });
	expect(g.body(asked)).toEqual(seats(row(b('Compact')), row(b('Wide')), row('Not yet', 'Dana, Eli')));
	expect(g.buttons(asked)).toEqual(PLAIN.map(({ label }) => ({ text: label, callback_data: expect.any(String) })));
	expect(await g.tap(asked, 0, { name: 'Dana' })).toMatchObject({ kind: 'answered', seq: 2 });
});

test('an entered choice that is taken out leaves the choices of the others, runs no command for one that was delivered, and the next one has a new key', async () => {
	const g = await group();
	const keys = () => g.delivered.map(({ delivery, by }) => [delivery, by.id]);
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'back' }));
	await g.tap(asked, 0, { user: ELI, name: 'Eli' });
	await g.chat.flush();
	await g.chat.pick('back', { label: 'Wide', user: DANA });
	await g.chat.flush();
	expect(keys()).toEqual([['back:1', ELI], ['back:2', DANA]]);
	expect(await g.chat.unpick('back', { user: DANA })).toMatchObject({ kind: 'ok', status: 'answered' });
	const left = await g.chat.wait('back', { seconds: 0 });
	expect(left).toMatchObject({ status: 'answered', answer: { label: 'Compact' }, by: { id: ELI } });
	expect(left).not.toHaveProperty('votes');
	expect(g.body(asked)).toEqual(seats(row(b('Compact'), b('Eli')), row(b('Wide'))));
	expect(g.buttons(asked).map((button) => button.text)).toEqual(['✓ Compact', 'Wide']);
	await g.chat.flush();
	expect(keys()).toHaveLength(2);
	expect(await g.chat.unpick('back', { user: ELI })).toMatchObject({ kind: 'refused', code: 'shape' });
	await g.tap(asked, 1, { name: 'Dana' });
	await g.chat.flush();
	expect(keys().slice(2)).toEqual([['back:3', DANA]]);
});

test('without another choice that answers, the question is pending again and keeps its votes', async () => {
	const g = await group();
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN, { decider: DANA }), { ref: 'again' }));
	await g.tap(asked, 0, { user: ELI, name: 'Eli' });
	await g.chat.pick('again', { label: 'Wide', user: DANA });
	expect(await g.chat.unpick('again', { user: DANA })).toMatchObject({ kind: 'ok', status: 'pending' });
	const waited = await g.chat.wait('again', { seconds: 0 });
	expect(waited).toMatchObject({ status: 'pending', votes: [{ by: { id: ELI }, answer: { label: 'Compact' } }] });
	expect(waited).not.toHaveProperty('answer');
	await g.chat.flush();
	expect(g.delivered).toEqual([]);
	await g.chat.pick('again', { label: 'Wide', user: ELI });
	await g.chat.unpick('again', { user: ELI });
	expect(await g.chat.wait('again', { seconds: 0 })).not.toHaveProperty('votes');
	await g.tap(asked, 1, { name: 'Dana' });
	await g.chat.flush();
	expect(g.delivered.map(({ delivery }) => delivery)).toEqual(['again:2']);
});

test('a choice of somebody else that was never delivered is delivered once the entered one after it is taken out, also while the entered one is on its way', async () => {
	let release = () => {};
	const hanging = new Promise<void>((resolve) => {
		release = resolve;
	});
	const seen: [string, number][] = [];
	const g = await group({
		onAnswer: async ({ delivery, by }) => {
			seen.push([delivery, by.id]);
			if (seen.length === 1) await hanging;
		},
	});
	const asked = sentOf(await g.chat.send(choice(QUESTION, PLAIN), { ref: 'owed' }));
	await g.tap(asked, 0, { user: ELI, name: 'Eli' });
	await g.chat.pick('owed', { label: 'Wide', user: DANA });
	const flushing = g.chat.flush();
	while (seen.length === 0) await Bun.sleep(5);
	await g.chat.unpick('owed', { user: DANA });
	release();
	await flushing;
	await g.chat.flush();
	expect(seen).toEqual([['owed:2', DANA], ['owed:3', ELI]]);
});

test('in a private chat a choice is entered without naming the user, and the message shows it like a tap', async () => {
	const g = await group({ chat: DANA, allow: [DANA] });
	const asked = sentOf(await g.chat.send(choice(QUESTION, OPTIONS, { view: g.view, in: 'view' }), { ref: 'own' }));
	expect(await g.chat.pick('own', { label: 'Wide' })).toMatchObject({ kind: 'ok', status: 'answered' });
	expect(g.body(asked)).toEqual(QUESTION);
	expect(g.buttons(asked)).toMatchObject([{ text: '✓ Wide', style: 'success' }]);
	expect(await g.chat.unpick('own')).toMatchObject({ kind: 'ok', status: 'pending' });
	expect(g.buttons(asked)).toMatchObject([{ text: defaultLabels.view }]);
	expect(await g.pick('own', 0, 1)).toBe(200);
	expect(await g.chat.wait('own', { seconds: 0 })).toMatchObject({ status: 'answered', answer: { label: 'Compact' } });
});
