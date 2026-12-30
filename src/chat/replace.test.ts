import { describe, expect, test } from 'bun:test';
import { choice, message, text } from '../core/builders.ts';
import { isRecord } from '../core/check.ts';
import type { Body, Call, CallResponse, Spec, Store } from '../core/types.ts';
import { CHAT, NOW, reply, tap } from '../fixtures.ts';
import { memoryStore } from '../store/memory.ts';
import { type Chat, createChat } from './create.ts';
import { checkedStore, fakeFiles, type Fault, setup, telegram } from './harness.ts';

const OLD = 'old00001';
const NEXT = 'next0001';
const THIRD = 'third001';
const FIRST = 1001;
const SUPERGROUP = -1001234567890;
const GROUP = -555;
const asked = (body: Body = { markdown: 'Deploy at 17:00?' }) => choice(body, [{ label: 'Deploy' }, { label: 'Wait' }]);
const again = asked({ markdown: 'Deploy at 18:00?' });
const REPLACED = 'Replaced by a newer question';
const SHOWN = `${REPLACED}\n\n<details><summary>Question</summary>\n\nDeploy at 17:00?\n\n</details>`;

const markdownOf = (shown: unknown) => (isRecord(shown) && isRecord(shown.rich_message) ? shown.rich_message.markdown : undefined);
const buttonsOf = (shown: unknown) => (isRecord(shown) && isRecord(shown.reply_markup) ? shown.reply_markup.inline_keyboard : undefined);

function told(server: ReturnType<typeof telegram>, titles: Record<number, string> = {}) {
	return async (call: Call): Promise<CallResponse> => {
		const title = titles[Number(call.payload.chat_id)];
		return call.method === 'getChat' && title !== undefined ? { ok: true, result: { id: call.payload.chat_id, type: 'group', title } } : server.call(call);
	};
}

describe('versionOf', () => {
	test('the old question says that it was replaced, keeps its text folded and takes no answer', async () => {
		const { chat, server, breaches } = setup();
		await chat.send(asked(), { ref: OLD });
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', ref: NEXT, status: 'pending', warnings: [] });
		expect(markdownOf(server.shows.get(FIRST))).toBe(SHOWN);
		expect(buttonsOf(server.shows.get(FIRST)) ?? []).toEqual([]);
		expect(await chat.handle(tap({ ref: OLD, button: 0, message: FIRST }))).toMatchObject({ kind: 'stale' });
		expect(await chat.handle(tap({ ref: NEXT, button: 0, message: FIRST + 1 }))).toMatchObject({ kind: 'answered', ref: NEXT });
		expect(breaches).toEqual([]);
	});

	test('a text question is replaced by one with options', async () => {
		const { chat, server } = setup();
		await chat.send(text({ html: 'When?' }), { ref: OLD });
		await chat.send(again, { ref: NEXT, versionOf: OLD });
		expect(server.shows.get(FIRST)?.rich_message).toEqual({ html: `${REPLACED}\n\n<details><summary>Question</summary>When?</details>` });
		expect(await chat.handle(reply({ id: 900, replyTo: FIRST, text: 'Now', markupRef: null }))).not.toMatchObject({ kind: 'answered' });
	});

	test.each([
		['a supergroup', CHAT, SUPERGROUP, `[Replaced by a newer question in Web](https://t.me/c/1234567890/${FIRST + 1})`],
		['a group', CHAT, GROUP, 'Replaced by a newer question in Web'],
		['the private chat', GROUP, CHAT, 'Replaced by a newer question in @probe\\_bot'],
	])('a question that moves to %s names it on the old message', async (_name, from, to, line) => {
		const server = telegram();
		const { store } = checkedStore(memoryStore());
		const io = { call: told(server, { [SUPERGROUP]: 'Web', [GROUP]: 'Web' }), store, allow: [CHAT], botUsername: 'probe_bot', now: () => NOW };
		await createChat({ ...io, chat: from }).send(asked(), { ref: OLD });
		expect(await createChat({ ...io, chat: to }).send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', warnings: [] });
		expect(String(markdownOf(server.shows.get(FIRST))).split('\n')[0]).toBe(line);
		expect(server.calls.findLast(({ call }) => call.method === 'editMessageText')?.call.payload).toMatchObject({ chat_id: from, message_id: FIRST });
	});

	test('an answer that arrives while the new question goes out counts and is delivered', async () => {
		const delivered: string[] = [];
		const server = telegram();
		const { store } = checkedStore(memoryStore());
		let late: (() => Promise<unknown>) | undefined;
		const chat: Chat = createChat({
			call: async (call) => {
				const now = call.method === 'sendRichMessage' ? late : undefined;
				late = now ? undefined : late;
				await now?.();
				return server.call(call);
			},
			store,
			chat: CHAT,
			now: () => NOW,
			onAnswer: async ({ ref, answer }) => void delivered.push(`${ref} ${answer.kind === 'choice' ? answer.label : answer.text}`),
		});
		await chat.send(asked(), { ref: OLD });
		late = () => chat.handle(tap({ ref: OLD, button: 1, message: FIRST }));
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', status: 'pending', warnings: [{ code: 'replaced-answered', message: expect.stringContaining('"Wait"') }] });
		await chat.flush();
		expect(delivered).toEqual([`${OLD} Wait`]);
		expect(await chat.get(OLD)).toMatchObject({ status: 'closed', answer: { label: 'Wait' } });
		expect(await chat.get(NEXT)).toMatchObject({ status: 'open' });
	});

	test.each<[string, Fault]>([
		['asks to repeat later', { busy: 30 }],
		['does not answer', 'lost'],
	])('an edit that Telegram %s is named and made by the next flush', async (_name, fault) => {
		const { chat, server, clock } = setup();
		await chat.send(asked(), { ref: OLD });
		server.fail(2, fault);
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', ref: NEXT, warnings: [{ code: 'not-shown', message: expect.stringContaining(`message of question ${OLD}`) }] });
		if (fault === 'lost') server.shows.set(FIRST, { rich_message: { markdown: 'Deploy at 17:00?' } });
		expect(markdownOf(server.shows.get(FIRST))).toBe('Deploy at 17:00?');
		expect(await chat.handle(tap({ ref: OLD, button: 0, message: FIRST }))).toMatchObject({ kind: 'stale' });
		clock.now += 180_000;
		await chat.flush();
		expect(markdownOf(server.shows.get(FIRST))).toBe(SHOWN);
	});

	test('a mention in the old question stays there when Telegram names no members', async () => {
		const server = telegram();
		let silent = false;
		const chat = createChat({
			call: async (call) => {
				if (call.method === 'getChatMember') return silent ? { ok: false, status: 429, description: 'Too Many Requests', retryAfter: 30 } : { ok: true, result: { status: 'member', user: { id: CHAT, is_bot: false, first_name: 'Dana', username: 'dana_k' } } };
				if (call.method === 'sendRichMessage' && server.count > 0) silent = true;
				return server.call(call);
			},
			store: memoryStore(),
			chat: SUPERGROUP,
			allow: [CHAT],
			now: () => NOW,
		});
		expect(await chat.send(asked({ markdown: '@dana_k Deploy at 17:00?' }), { ref: OLD })).toMatchObject({ kind: 'ok' });
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', warnings: [] });
		expect(markdownOf(server.shows.get(FIRST))).toStartWith(`[${REPLACED}](https://t.me/c/1234567890/${FIRST + 1})`);
	});

	test('of two questions that replace the same one, the second is refused and names the first', async () => {
		const server = telegram();
		let during: (() => Promise<unknown>) | undefined;
		const chat: Chat = createChat({
			call: async (call) => {
				const now = call.method === 'sendRichMessage' ? during : undefined;
				during = now ? undefined : during;
				await now?.();
				return server.call(call);
			},
			store: memoryStore(),
			chat: CHAT,
			now: () => NOW,
		});
		await chat.send(asked(), { ref: OLD });
		const third = asked({ markdown: 'Deploy at 19:00?' });
		during = async () => expect(await chat.send(third, { ref: THIRD, versionOf: OLD })).toMatchObject({ kind: 'refused', code: 'closed', reason: expect.stringContaining(`question ${NEXT} already replaces`) });
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', warnings: [] });
		expect(await chat.send(third, { ref: THIRD, versionOf: OLD })).toMatchObject({ kind: 'refused', code: 'closed', reason: expect.stringContaining(`replace ${NEXT}`) });
		expect(await chat.send(third, { ref: THIRD, versionOf: NEXT })).toMatchObject({ kind: 'ok', warnings: [] });
		expect([await chat.get(OLD), await chat.get(NEXT), await chat.get(THIRD)].map((question) => question?.status)).toEqual(['closed', 'closed', 'open']);
	});

	test('another text under the ref of an unconfirmed new question is refused, and the old question still closes', async () => {
		const { chat, server, clock } = setup();
		await chat.send(asked(), { ref: OLD });
		server.fail(1, 'lost');
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'uncertain' });
		expect(await chat.send(asked({ markdown: 'Deploy at 19:00?' }), { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'refused', code: 'ref-conflict' });
		await chat.handle(tap({ ref: NEXT, button: 0, message: FIRST + 1 }));
		clock.now += 180_000;
		await chat.flush();
		expect(await chat.get(OLD)).toMatchObject({ status: 'closed' });
	});

	test('the old question takes no answer once the new message is out, also while its files still upload', async () => {
		const server = telegram();
		let during: (() => Promise<unknown>) | undefined;
		const chat: Chat = createChat({
			call: async (call) => {
				if (call.method === 'sendPhoto') await during?.();
				return server.call(call);
			},
			store: memoryStore(),
			chat: CHAT,
			files: fakeFiles().files,
			now: () => NOW,
		});
		await chat.send(asked(), { ref: OLD });
		during = async () => expect(await chat.handle(tap({ ref: OLD, button: 0, message: FIRST }))).toMatchObject({ kind: 'stale' });
		expect(await chat.send(choice({ markdown: 'Deploy at 18:00?' }, [{ label: 'Deploy' }, { label: 'Wait' }], { attach: [{ path: 'a.png' }] }), { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', warnings: [] });
		expect(await chat.get(OLD)).toMatchObject({ status: 'closed' });
		expect.assertions(3);
	});

	test('an answer that comes just before the old question is marked stops the new one', async () => {
		const server = telegram();
		const store = memoryStore();
		let first = true;
		const chat: Chat = createChat({
			call: server.call,
			store: {
				...store,
				set: async (key, value) => {
					await store.set(key, value);
					if (key !== `q:${NEXT}` || !first) return;
					first = false;
					await chat.handle(tap({ ref: OLD, button: 1, message: FIRST }));
				},
			},
			chat: CHAT,
			now: () => NOW,
		});
		await chat.send(asked(), { ref: OLD });
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'refused', code: 'closed', reason: expect.stringContaining('"Wait"') });
		expect(await chat.get(NEXT)).toBeUndefined();
		expect(server.shows.has(FIRST + 1)).toBe(false);
	});

	test('a new question that Telegram refuses leaves the old one open for another version', async () => {
		const { chat, server } = setup();
		await chat.send(asked(), { ref: OLD });
		server.fail(1, 'refused');
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'refused' });
		await chat.flush();
		expect(await chat.get(OLD)).toMatchObject({ status: 'open' });
		expect(await chat.send(again, { ref: THIRD, versionOf: OLD })).toMatchObject({ kind: 'ok', warnings: [] });
		expect(await chat.get(OLD)).toMatchObject({ status: 'closed' });
	});

	test('asking again works after the old question was cleaned up', async () => {
		const { chat, inner, server } = setup();
		await chat.send(asked(), { ref: OLD });
		await chat.send(again, { ref: NEXT, versionOf: OLD });
		await inner.set(`t:${OLD}`, { v: 1, at: NOW });
		await inner.delete(`q:${OLD}`);
		const calls = server.count;
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', ref: NEXT, warnings: [] });
		expect(server.count).toBe(calls);
	});

	test('a confirmed change gives no warning when an earlier edit went without an answer', async () => {
		const { chat, server } = setup();
		const sent = await chat.send(asked(), { ref: OLD });
		if (sent.kind !== 'ok' || !sent.sent) throw new Error('nothing was sent');
		server.fail(1, 'lost');
		await chat.edit(sent.sent, { markdown: 'Deploy at 17:30?' });
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', warnings: [] });
	});

	test('a ref that belongs to another question never touches the old one', async () => {
		const written: string[] = [];
		const store = memoryStore();
		const server = telegram();
		const chat = createChat({ call: server.call, store: { ...store, set: (key, value) => (written.push(key), store.set(key, value)) }, chat: CHAT, now: () => NOW });
		await chat.send(asked(), { ref: OLD });
		await chat.send(again, { ref: NEXT });
		written.length = 0;
		expect(await chat.send(asked({ markdown: 'Deploy at 19:00?' }), { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'refused', code: 'ref-conflict' });
		expect(written).toEqual([]);
	});

	test('a new question that was closed without an answer leaves the old one open', async () => {
		const { chat, server, clock } = setup();
		await chat.send(asked(), { ref: OLD });
		server.fail(1, 'lost');
		await chat.send(again, { ref: NEXT, versionOf: OLD });
		expect(await chat.send(asked({ markdown: 'Deploy at 19:00?' }), { ref: THIRD, versionOf: OLD })).toMatchObject({ kind: 'refused', reason: expect.stringContaining(`close ${NEXT}`) });
		await chat.close(NEXT);
		await chat.handle(tap({ ref: NEXT, button: 0, message: FIRST + 1 }));
		clock.now += 180_000;
		await chat.flush();
		expect(await chat.get(OLD)).toMatchObject({ status: 'open' });
		expect(await chat.send(asked({ markdown: 'Deploy at 19:00?' }), { ref: THIRD, versionOf: OLD })).toMatchObject({ kind: 'ok' });
		expect(await chat.get(OLD)).toMatchObject({ status: 'closed', replacedBy: THIRD });
	});

	test('a replaced question does not replace its own new version', async () => {
		const { chat } = setup();
		await chat.send(asked(), { ref: OLD });
		await chat.send(again, { ref: NEXT, versionOf: OLD });
		expect(await chat.send(asked(), { ref: OLD, versionOf: NEXT })).toMatchObject({ kind: 'refused', code: 'ref-conflict' });
		expect(await chat.get(NEXT)).toMatchObject({ status: 'open' });
	});

	test('a mark whose new question was never stored neither closes the old one nor hides its answer', async () => {
		const { chat, inner, server } = setup();
		await chat.send(asked(), { ref: OLD });
		await inner.set(`q:${OLD}`, { ...(await chat.get(OLD)), replacedBy: NEXT });
		await chat.flush();
		await chat.handle(tap({ ref: OLD, button: 1, message: FIRST }));
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'refused', code: 'closed', reason: expect.stringContaining('"Wait"') });
		expect(server.shows.has(FIRST + 1)).toBe(false);
	});

	test('a question whose new version was itself replaced still closes', async () => {
		const { chat, inner } = setup();
		await chat.send(asked(), { ref: OLD });
		const open = await chat.get(OLD);
		await chat.send(again, { ref: NEXT, versionOf: OLD });
		await chat.send(asked({ markdown: 'Deploy at 19:00?' }), { ref: THIRD, versionOf: NEXT });
		await inner.set(`q:${OLD}`, { ...open, replacedBy: NEXT });
		await chat.flush();
		expect(await chat.get(OLD)).toMatchObject({ status: 'closed' });
	});

	test('asking again with the same ref sends nothing', async () => {
		const { chat, server } = setup();
		await chat.send(asked(), { ref: OLD });
		await chat.send(again, { ref: NEXT, versionOf: OLD });
		const calls = server.count;
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD })).toMatchObject({ kind: 'ok', ref: NEXT, status: 'pending' });
		expect(server.count).toBe(calls);
	});

	test('a refused question leaves the old one as it was, also for a later question with that ref', async () => {
		const { chat, server } = setup();
		await chat.send(asked(), { ref: OLD });
		const before = await chat.get(OLD);
		expect(await chat.send(again, { ref: NEXT, versionOf: OLD, needsListener: true })).toMatchObject({ kind: 'refused', code: 'no-listener' });
		expect(await chat.get(OLD)).toEqual(before!);
		await chat.send(again, { ref: NEXT });
		await chat.flush();
		expect(await chat.get(OLD)).toMatchObject({ status: 'open' });
		expect(markdownOf(server.shows.get(FIRST))).toBe('Deploy at 17:00?');
	});

	test.each<[string, string, (chat: Chat, server: ReturnType<typeof telegram>) => Promise<unknown>, string, Spec?]>([
		['an unknown question', OLD, async () => {}, 'unknown-ref'],
		['a closed question', OLD, async (chat) => (await chat.send(asked(), { ref: OLD }), chat.close(OLD)), 'closed'],
		['an answered question', OLD, async (chat) => (await chat.send(asked(), { ref: OLD }), chat.handle(tap({ ref: OLD, button: 0, message: FIRST }))), 'closed'],
		['a question without a known message', OLD, async (chat, server) => (server.fail(0, 'lost'), chat.send(asked(), { ref: OLD })), 'unconfirmed-message'],
		['a permission question', 'hook-0000000001', async () => {}, 'shape'],
		['itself', NEXT, async (chat) => chat.send(asked(), { ref: NEXT }), 'shape'],
		['a question by a plain message', OLD, async (chat) => chat.send(asked(), { ref: OLD }), 'shape', message({ markdown: 'Done.' })],
	])('%s is not replaced, and nothing goes out', async (_name, old, prepare, code, spec = again) => {
		const { chat, server } = setup();
		await prepare(chat, server);
		const calls = server.count;
		for (const dryRun of [true, false]) expect(await chat.send(spec, { ...(spec.answer ? { ref: NEXT } : {}), versionOf: old, dryRun })).toMatchObject({ kind: 'refused', code });
		expect(server.count).toBe(calls);
	});
});

class Died extends Error {}

function mortal(store: Store, call: (call: Call) => Promise<CallResponse>, at: number, when: 'before' | 'after') {
	let step = 0;
	let dead = false;
	async function live<T>(act: () => Promise<T>): Promise<T> {
		const last = step++ === at;
		if (last && when === 'before') dead = true;
		if (dead) throw new Died();
		const result = await act();
		if (last) dead = true;
		if (dead) throw new Died();
		return result;
	}
	return {
		died: () => dead,
		call: (request: Call) => live(() => call(request)),
		store: {
			...store,
			set: (key, value) => live(() => store.set(key, value)),
			delete: (key) => live(() => store.delete(key)),
			get: async (key) => {
				if (dead) throw new Died();
				return store.get(key);
			},
		} satisfies Store,
	};
}

test.each(['before', 'after'] as const)('a process that dies %s any write or call leaves one question that takes answers', async (when) => {
	let steps = 0;
	for (let at = 0; ; at++) {
		const { chat, server, inner, clock, breaches } = setup();
		await chat.send(asked(), { ref: OLD });
		const process = mortal(inner, server.call, at, when);
		await createChat({ call: process.call, store: process.store, chat: CHAT, now: () => clock.now })
			.send(again, { ref: NEXT, versionOf: OLD })
			.catch(() => {});
		if (!process.died()) break;
		steps++;
		clock.now += 180_000;
		await chat.flush();
		const label = `step ${at}`;
		if (server.shows.has(FIRST + 1)) {
			await chat.handle(tap({ ref: NEXT, button: 0, message: FIRST + 1 }));
			await chat.flush();
			expect(await chat.get(NEXT), label).toMatchObject({ status: 'answered' });
			expect(await chat.get(OLD), label).toMatchObject({ status: 'closed' });
			expect(markdownOf(server.shows.get(FIRST)), label).toBe(SHOWN);
		} else {
			expect(await chat.handle(tap({ ref: OLD, button: 0, message: FIRST })), label).toMatchObject({ kind: 'answered', ref: OLD });
		}
		expect(breaches, label).toEqual([]);
	}
	expect(steps).toBeGreaterThan(7);
});
