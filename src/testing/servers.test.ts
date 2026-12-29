import { afterEach, expect, test } from 'bun:test';
import { choice, createChat } from '../index.ts';
import { memoryStore } from '../store/memory.ts';
import { fetchCall } from '../telegram/index.ts';
import { type FakeBotApi, fakeBotApi, launchKey, memoryStorage } from './index.ts';
import { viewClient } from '../view/index.ts';
import { createViewHandler } from '../view/handler.ts';
import captionRefused from '../../facts/records/08-caption-1025.json';

let api: FakeBotApi | undefined;
afterEach(() => api?.stop());

test('a chat asks on the fake Bot API and takes the tap a user makes there', async () => {
	api = fakeBotApi();
	const chat = createChat({ call: fetchCall({ token: api.token, apiUrl: api.url }), store: memoryStore(), chat: 111 });
	const sent = await chat.send(choice({ markdown: 'Merge now?' }, [{ label: 'Merge' }, { label: 'Wait' }]), { ref: 'merge001' });
	if (sent.kind !== 'ok' || !sent.sent) throw new Error(sent.kind);
	const tap = api.tap(sent.sent.message, 1);
	await chat.handle(tap as unknown as Parameters<typeof chat.handle>[0]);
	expect(await chat.get('merge001')).toMatchObject({ status: 'answered' });
});

test('the fake Bot API refuses a caption over the limit as Telegram did', async () => {
	api = fakeBotApi();
	const send = (caption: string) => fetch(`${api?.url}/bot${api?.token}/sendDocument`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: 111, caption }) });
	const refused = await send('x'.repeat(1_025));
	expect({ status: refused.status, body: await refused.json() }).toEqual(captionRefused);
	expect((await send('x'.repeat(1_024))).status).toBe(200);
});

test('a view host in memory opens a view for launch data of its own bot and user only', async () => {
	const origin = 'https://views.example.com';
	const { hex, launch } = await launchKey();
	const handle = createViewHandler({ storage: memoryStorage().storage, botId: '333', allowedUsers: [444], uploadKey: 'u'.repeat(32), mediaKey: 'm'.repeat(32), publicKey: hex });
	expect(await viewClient({ origin, uploadKey: 'u'.repeat(32), fetch: handle }).version()).toMatchObject({ kind: 'ok' });
	const open = async (user: Parameters<typeof launch>[0]) => (await handle(new Request(`${origin}/api/view?v=${'A'.repeat(22)}`, { headers: { Authorization: `tma ${await launch(user)}` } }))).status;
	expect(await open({ botId: '333', userId: 444 })).toBe(404);
	expect(await open({ botId: '333', userId: 445 })).toBe(401);
	expect(await open({ botId: '222', userId: 444 })).toBe(401);
});
