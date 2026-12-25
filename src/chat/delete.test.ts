import { afterEach, beforeEach, expect, test } from 'bun:test';
import { message, yesNo } from '../core/builders.ts';
import { memoryStore } from '../store/memory.ts';
import { CHANNEL, type FakeBotApi, fakeBotApi, GROUP, TOKEN } from '../telegram/fake-server.ts';
import { fetchCall } from '../telegram/fetch.ts';
import { PACING } from './calls.ts';
import { type Chat, type ChatIO, createChat } from './create.ts';

const DANA = 111;
const VIEW = 'Zr8kQ2vT0mN4xW6yB1cD3e';

let server: FakeBotApi;
let interval: number;
beforeEach(() => {
	interval = PACING.interval;
	PACING.interval = 0;
	server = fakeBotApi();
});
afterEach(() => {
	PACING.interval = interval;
	server.stop();
});

const chatIn = (chat: number, io: Partial<ChatIO> = {}) => createChat({ call: fetchCall({ token: TOKEN, apiUrl: server.url }), store: memoryStore(), chat, allow: [DANA], ...io });

async function sent(chat: Chat, body: string, extra: { view?: string } = {}): Promise<number> {
	const outcome = await chat.send(message({ markdown: body }, extra));
	if (outcome.kind !== 'ok' || !outcome.sent) throw new Error(`"${body}" was not sent: ${JSON.stringify(outcome)}`);
	return outcome.sent.message;
}

async function asked(chat: Chat, ref: string): Promise<number> {
	const outcome = await chat.send(yesNo({ markdown: 'Deploy now?' }), { ref });
	if (outcome.kind !== 'ok' || !outcome.sent) throw new Error(`question ${ref} was not sent: ${JSON.stringify(outcome)}`);
	return outcome.sent.message;
}

function said(chat: number, text: string): number {
	const id = 5000 + server.others.size;
	server.push({ message: { message_id: id, from: { id: DANA, is_bot: false, first_name: 'Dana' }, chat: { id: chat, type: chat < 0 ? 'supergroup' : 'private' }, date: 1, text } });
	return id;
}

const shown = () => [...server.messages.keys(), ...server.others.keys()];

for (const [place, id] of [
	['a private chat', DANA],
	['a group', GROUP],
] as const) {
	test(`in ${place} the named messages of the bot go, and every other message stays`, async () => {
		const chat = chatIn(id);
		const [first, second, third] = [await sent(chat, 'One'), await sent(chat, 'Two'), await sent(chat, 'Three')];
		const theirs = said(id, 'Thanks');
		expect(await chat.delete([third, first, first])).toEqual({ kind: 'ok', deleted: [third, first], missing: [] });
		expect(shown()).toEqual([second, theirs]);
	});

	test(`in ${place} one message of a person among the ids keeps them all`, async () => {
		const chat = chatIn(id);
		const own = await sent(chat, 'One');
		const theirs = said(id, 'Thanks');
		for (const options of [{}, { dryRun: true }]) {
			expect(await chat.delete([own, theirs], options)).toMatchObject({ kind: 'refused', code: 'forbidden', reason: expect.stringContaining(`message ${theirs}`) });
		}
		expect(shown()).toEqual([own, theirs]);
	});
}

test('a second run counts what is gone as missing and deletes the rest', async () => {
	const chat = chatIn(DANA);
	const [first, second] = [await sent(chat, 'One'), await sent(chat, 'Two')];
	await chat.delete([first]);
	expect(await chat.delete([first, second])).toEqual({ kind: 'ok', deleted: [second], missing: [first] });
});

test('a message that goes between the check and the delete counts as missing', async () => {
	const chat = chatIn(DANA);
	const own = await sent(chat, 'One');
	server.fail('deleteMessage', { status: 400, description: 'Bad Request: message to delete not found' });
	expect(await chat.delete([own])).toEqual({ kind: 'ok', deleted: [], missing: [own] });
});

test('a message Telegram keeps is named with the reason, holds its button, and the others still go', async () => {
	const chat = chatIn(DANA, { viewOrigin: 'https://views.example.com' });
	const old = await sent(chat, 'One', { view: VIEW });
	const fresh = await sent(chat, 'Two');
	const button = structuredClone(server.messages.get(old)?.reply_markup);
	expect(button).toBeDefined();
	server.age(old);
	expect(await chat.delete([old, fresh])).toEqual({ kind: 'partial', deleted: [fresh], missing: [], failed: [{ message: old, class: 'refused', reason: "Bad Request: message can't be deleted for everyone" }] });
	expect(server.messages.get(old)?.reply_markup).toEqual(button);
});

test('a delete without an answer is named as uncertain', async () => {
	const chat = chatIn(DANA);
	const own = await sent(chat, 'One');
	server.fail('deleteMessage', { status: 502 });
	expect(await chat.delete([own])).toMatchObject({ kind: 'partial', deleted: [], failed: [{ message: own, class: 'uncertain' }] });
});

test('a message that a long rate limit keeps is named as not deleted', async () => {
	const chat = chatIn(DANA);
	const own = await sent(chat, 'One');
	server.fail('deleteMessage', { status: 429, retryAfter: 60 });
	expect(await chat.delete([own])).toMatchObject({ kind: 'partial', deleted: [], missing: [], failed: [{ message: own, reason: expect.stringContaining('wait longer') }] });
	expect(shown()).toEqual([own]);
});

test('a dry run names what would go and what is gone, and deletes nothing', async () => {
	const chat = chatIn(DANA);
	const [first, second] = [await sent(chat, 'One'), await sent(chat, 'Two')];
	await chat.delete([first]);
	expect(await chat.delete([first, second], { dryRun: true })).toEqual({ kind: 'dry', messages: [second], missing: [first] });
	expect(shown()).toEqual([second]);
});

test('an answer that does not name the sender keeps every message', async () => {
	const chat = chatIn(DANA);
	const ids = [await sent(chat, 'One'), await sent(chat, 'Two')];
	server.fail('editMessageReplyMarkup', { status: 400, description: 'Bad Request: chat not found' });
	expect(await chat.delete(ids)).toMatchObject({ kind: 'refused', code: 'server', reason: expect.stringContaining('chat not found') });
	server.fail('editMessageReplyMarkup', { status: 502 });
	expect(await chat.delete(ids)).toMatchObject({ kind: 'uncertain', reason: expect.stringContaining('nothing was deleted') });
	server.fail('editMessageReplyMarkup', { status: 429, retryAfter: 60 });
	expect(await chat.delete(ids)).toMatchObject({ kind: 'refused', code: 'busy', reason: expect.stringContaining('nothing was deleted') });
	expect(shown()).toEqual(ids);
});

test('a group whose kind Telegram does not say keeps every message', async () => {
	const chat = chatIn(GROUP);
	const own = await sent(chat, 'One');
	server.fail('getChat', { status: 502 });
	expect(await chat.delete([own])).toMatchObject({ kind: 'refused', code: 'server', reason: expect.stringContaining('nothing was deleted') });
	expect(shown()).toEqual([own]);
});

test('a question keeps its message until it is closed, before and after its answer', async () => {
	const chat = chatIn(DANA);
	const own = await sent(chat, 'One');
	const question = await asked(chat, 'deploy');
	const refusal = { kind: 'refused', code: 'open-question', reason: expect.stringContaining('question deploy') };
	expect(await chat.delete([own, question])).toMatchObject(refusal);
	await chat.handle(server.tap(question, 0));
	expect(await chat.delete([question])).toMatchObject(refusal);
	expect(shown()).toEqual([own, question]);
	await chat.close('deploy');
	expect(await chat.delete([question])).toEqual({ kind: 'ok', deleted: [question], missing: [] });
	expect(await chat.wait('deploy', { seconds: 0 })).toMatchObject({ answer: { value: 'yes' } });
});

test('the question of a permission hook keeps its message, also once it is closed', async () => {
	const chat = chatIn(DANA);
	const question = await asked(chat, 'hook-1');
	await chat.close('hook-1');
	expect(await chat.delete([question])).toMatchObject({ kind: 'refused', reason: expect.stringContaining('permission hook') });
	expect(shown()).toEqual([question]);
});

test('in a channel, where an admin bot may edit the posts of others, nothing goes', async () => {
	const chat = chatIn(CHANNEL);
	const post = await sent(chat, 'One');
	expect(await chat.delete([post])).toMatchObject({ kind: 'refused', code: 'chat' });
	expect(shown()).toEqual([post]);
});

test('a list without ids and an id that is no message id are refused', async () => {
	const chat = chatIn(DANA);
	const own = await sent(chat, 'One');
	for (const ids of [[], [own, 0], [own, 1.5]]) expect(await chat.delete(ids)).toMatchObject({ kind: 'refused', code: 'shape' });
	expect(shown()).toEqual([own]);
});
