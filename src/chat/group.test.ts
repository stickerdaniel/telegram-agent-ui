import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { choice, message, text } from '../core/builders.ts';
import { isRecord } from '../core/check.ts';
import type { Outcome, Sent, ViewClient } from '../core/types.ts';
import { memoryStore } from '../store/memory.ts';
import { fakeBotApi, GROUP, TOKEN } from '../telegram/fake-server.ts';
import { fetchCall } from '../telegram/fetch.ts';
import { applyChoices } from '../telegram/listen.ts';
import { viewClient } from '../view/client.ts';
import { BOT, launchKey, MEDIA_KEY, memoryStorage, ORIGIN, UPLOAD_KEY } from '../view/fixtures.ts';
import { createViewHandler } from '../view/handler.ts';
import { PACING } from './calls.ts';
import { type ChatIO, createChat } from './create.ts';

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
	const chat = createChat({ call: fetchCall({ token: TOKEN, apiUrl: server.url }), store: memoryStore(), chat: GROUP, allow: [DANA, ELI], viewOrigin: ORIGIN, botUsername: 'probe_bot', views, ...io });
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
		tap: (at: Sent, button: number, options: { user?: number } = {}) => chat.handle(JSON.parse(JSON.stringify(server.tap(at.message, button, options)))),
		pick: async (ref: string, n: number, id: number, options: { userId?: number; comment?: string } = {}) => {
			const posted = await handle(
				new Request(`${ORIGIN}/api/answer?v=${put.id}&q=${ref}&n=${n}&c=${cid(id)}`, { method: 'POST', headers: { Authorization: `tma ${await launch({ userId: options.userId ?? DANA, start: put.id })}` }, ...(options.comment !== undefined ? { body: options.comment } : {}) }),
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
