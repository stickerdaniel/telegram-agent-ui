import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { createChat, type Delivered } from '../chat/create.ts';
import { choice } from '../core/builders.ts';
import { viewUrl } from '../core/render.ts';
import { until, viewWorker } from '../secret/fixtures.ts';
import { memoryStore } from '../store/memory.ts';
import { fakeBotApi, TOKEN } from '../telegram/fake-server.ts';
import { fetchCall } from '../telegram/fetch.ts';
import { LISTEN, listen } from '../telegram/listen.ts';
import { viewClient } from '../view/client.ts';
import { launchKey, ORIGIN, UPLOAD_KEY } from '../view/fixtures.ts';
import { WATCH_PATH, WATCH_PROTOCOL, watchTicket } from '../view/watch.ts';

setDefaultTimeout(240_000);

const { hex, launch } = await launchKey();
const worker = viewWorker(hex);
const stopping = new AbortController();
const TABS = ['Compact', 'Wide'];
const cid = (n: number) => `c${String(n).padStart(21, '0')}`;

async function published() {
	const views = viewClient({ origin: worker.origin, uploadKey: UPLOAD_KEY });
	const put = await views.put({ view: { v: 1, tabs: TABS.map((label) => ({ label, content: { markdown: label } })) }, media: [] });
	if (put.kind !== 'ok') throw new Error(`not published: ${JSON.stringify(put)}`);
	const pick = async (ref: string, n: number, id: string) => fetch(`${worker.origin}/api/answer?v=${put.id}&q=${ref}&n=${n}&c=${id}`, { method: 'POST', headers: { Authorization: `tma ${await launch()}` } });
	return { views, id: put.id, pick };
}

const server = fakeBotApi();
const call = fetchCall({ token: TOKEN, apiUrl: server.url });
const store = memoryStore();
const delivered: Delivered[] = [];
let end = async () => {};

async function asked(ref: string) {
	const { views, id, pick } = await published();
	const chat = createChat({ call, store, chat: 111, viewOrigin: ORIGIN, views, onAnswer: async (answer) => void delivered.push(answer) });
	const sent = await chat.send(choice({ markdown: 'Which layout?' }, TABS.map((label) => ({ label, tab: label })), { view: id, in: 'view' }), { ref });
	if (sent.kind !== 'ok' || !sent.sent) throw new Error(`not sent: ${JSON.stringify(sent)}`);
	const { message } = sent.sent;
	const marked = { inline_keyboard: [[{ text: '✓ Wide', web_app: { url: viewUrl({ id, origin: ORIGIN }, ref, 'Wide') }, style: 'success' }]] };
	return { chat, views, pick: (n: number) => pick(ref, 1, cid(n)), marked: () => Bun.deepEquals(server.messages.get(message)?.reply_markup, marked) };
}

beforeAll(async () => {
	await worker.start({ relay: false });
	const older = await asked('older');
	expect((await older.pick(1)).status).toBe(200);
	await worker.stop();
	await worker.start();
	LISTEN.choices = LISTEN.beat = 3_600_000;
	const running = listen({ chat: older.chat, target: 111, origin: server.url, allow: [111], call, store, views: older.views, signal: stopping.signal });
	end = async () => {
		stopping.abort();
		await running;
	};
});

afterAll(async () => {
	await end();
	await worker.stop();
	worker.remove();
	server.stop();
});

test('a pick that an older host kept is applied after the update', async () => {
	await until(() => delivered.some((answer) => answer.ref === 'older'), 20_000, 'the pick of the older host');
});

test('a pick marks the message over the open connection, without a pass of the clock', async () => {
	const live = await asked('live');
	const second = live.views.watch?.(() => {});
	await until(() => second?.open(), 10_000, 'the connection of a listener');
	const tapped = Date.now();
	expect((await live.pick(2)).status).toBe(200);
	await until(live.marked, 10_000, 'the check in the message');
	expect(Date.now() - tapped).toBeLessThan(5_000);
	const left = async () => {
		const read = await live.views.choices();
		return read.kind === 'ok' ? read.choices.length : undefined;
	};
	for (const end = Date.now() + 5_000; Date.now() < end && (await left()) !== 0; ) await Bun.sleep(50);
	expect(await left()).toBe(0);
	second?.close();
});

test('the connection opens only with the ticket of the upload key, and closes at once', async () => {
	const opens = (protocols: string[]) =>
		new Promise<boolean>((resolve) => {
			const socket = new WebSocket(`${worker.origin.replace('http', 'ws')}${WATCH_PATH}`, protocols);
			socket.onopen = () => {
				socket.close();
				resolve(true);
			};
			socket.onerror = () => resolve(false);
		});
	expect(await opens([WATCH_PROTOCOL, 'f'.repeat(64)])).toBe(false);
	expect(await opens([WATCH_PROTOCOL])).toBe(false);
	expect((await fetch(`${worker.origin}${WATCH_PATH}`, { headers: { Authorization: `Bearer ${UPLOAD_KEY}` } })).status).toBe(401);
	const socket = new WebSocket(`${worker.origin.replace('http', 'ws')}${WATCH_PATH}`, [WATCH_PROTOCOL, await watchTicket(UPLOAD_KEY)]);
	await new Promise((resolve) => (socket.onopen = resolve));
	let closed = false;
	socket.onclose = () => (closed = true);
	socket.close();
	await until(() => closed, 3_000, 'the end of the connection');
	expect(closed).toBe(true);
});
