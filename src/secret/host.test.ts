import { expect, test } from 'bun:test';
import { BOT, launchKey, MEDIA_KEY, memoryStorage, ORIGIN, UPLOAD_KEY, USER } from '../view/fixtures.ts';
import { createViewHandler } from '../view/handler.ts';
import { newSid } from './fixtures.ts';

const { hex, launch } = await launchKey();
const [ID, DIGEST] = ['i'.repeat(43), 'd'.repeat(43)];
const EXP = Math.floor(Date.now() / 1000) + 600;

function host() {
	const asked: { id: string; path: string; body: unknown }[] = [];
	const config = { storage: memoryStorage().storage, botId: BOT, allowedUsers: [USER], uploadKey: UPLOAD_KEY, mediaKey: MEDIA_KEY, publicKey: hex };
	const handle = createViewHandler({
		...config,
		secretRelay: async (id, request) => {
			asked.push({ id, path: new URL(request.url).pathname, body: JSON.parse(await request.text()) });
			return Response.json({ state: 'open' });
		},
	});
	return { asked, handle, without: createViewHandler(config) };
}

const PAGE = { Origin: ORIGIN };
const post = (path: string, body: string, headers: Record<string, string> = PAGE) => new Request(`${ORIGIN}/secret${path}`, { method: 'POST', headers, body });

test('a request of another origin or without one gets 403, reaches no relay, and its body stays unread', async () => {
	const { handle, asked } = host();
	const initData = await launch();
	const body = JSON.stringify({ id: ID, digest: DIGEST, initData, sid: newSid(), sealed: 'AAAA', exp: EXP });
	const strangers: Record<string, string>[] = [{ Origin: 'null' }, { Origin: 'https://elsewhere.example' }, { Origin: `${ORIGIN}.example` }];
	for (const path of ['/state', '/submit', '/open', '/hold', '']) {
		for (const headers of [...strangers, ...(path === '/state' || path === '/submit' ? [{}] : [])]) {
			const request = post(path, body, { ...headers, Authorization: `Bearer ${UPLOAD_KEY}` });
			expect((await handle(request)).status, `${path} ${JSON.stringify(headers)}`).toBe(403);
			expect(request.bodyUsed).toBe(false);
		}
	}
	const upgrade = { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `telegram-agent-ui.secret, ${ID}` };
	for (const headers of strangers) expect((await handle(new Request(`${ORIGIN}/secret/hold`, { headers: { ...upgrade, ...headers } }))).status).toBe(403);
	expect((await handle(new Request(`${ORIGIN}/secret/state`, { method: 'OPTIONS', headers: { Origin: 'null' } }))).status).toBe(403);
	expect(asked).toEqual([]);
});

test('only the upload key registers a form', async () => {
	const { handle, asked } = host();
	const body = JSON.stringify({ id: ID, exp: EXP, digest: DIGEST });
	for (const headers of [{}, { Authorization: 'Bearer wrong-key-0123456789' }, { Authorization: `tma ${await launch()}` }]) expect((await handle(post('/open', body, headers))).status).toBe(401);
	expect(asked).toEqual([]);
	const auth = { Authorization: `Bearer ${UPLOAD_KEY}` };
	expect((await handle(post('/open', body, auth))).status).toBe(200);
	expect(asked).toEqual([{ id: ID, path: '/open', body: { exp: EXP, digest: DIGEST } }]);
	for (const bad of ['', '[]', JSON.stringify({ id: 'x', exp: EXP, digest: DIGEST }), JSON.stringify({ id: ID, exp: '1', digest: DIGEST }), JSON.stringify({ id: ID, exp: EXP }), `${body}${' '.repeat(1024)}`]) expect((await handle(post('/open', bad, auth))).status).toBe(400);
	expect(asked).toHaveLength(1);
});

test('another user, a forged signature, launch data older than 24 h and none at all are denied before the relay', async () => {
	const { handle, asked } = host();
	const now = Math.floor(Date.now() / 1000);
	const valid = await launch();
	const refused = {
		'another user': await launch({ userId: 42 }),
		'another user under a real signature': valid.replace(String(USER), String(USER + 1)),
		'a forged signature': valid.replace(/signature=./, (match) => `signature=${match.endsWith('A') ? 'B' : 'A'}`),
		'old launch data': await launch({ authDate: now - 86_405 }),
		'no launch data': '',
		'no text': 7,
	};
	for (const [what, initData] of Object.entries(refused)) {
		for (const path of ['/state', '/submit']) {
			const response = await handle(post(path, JSON.stringify({ id: ID, digest: DIGEST, initData, sid: newSid(), sealed: 'AAAA' })));
			expect({ status: response.status, body: await response.json() }, what).toEqual({ status: 403, body: { state: 'denied' } });
		}
	}
	expect(asked).toEqual([]);
	for (const initData of [valid, await launch({ authDate: now - 80_000 })]) expect(await (await handle(post('/state', JSON.stringify({ id: ID, digest: DIGEST, initData })))).json()).toEqual({ state: 'open' });
	expect(asked).toHaveLength(2);
});

test('launch data that opens a form after hours opens no view', async () => {
	const { handle } = host();
	const old = await launch({ authDate: Math.floor(Date.now() / 1000) - 80_000 });
	expect((await handle(new Request(`${ORIGIN}/api/view?v=${'v'.repeat(22)}`, { headers: { Authorization: `tma ${old}` } }))).status).toBe(401);
});

test('a submission over 64 KB is too large, and one with a broken id reaches no relay', async () => {
	const { handle, asked } = host();
	const initData = await launch();
	const large = await handle(post('/submit', JSON.stringify({ id: ID, digest: DIGEST, initData, sid: newSid(), sealed: 'A'.repeat(64 * 1024) })));
	expect({ status: large.status, body: await large.json() }).toEqual({ status: 413, body: { state: 'large' } });
	for (const broken of [{ sid: 'x' }, { sealed: 'a b' }, { id: '../x' }, { digest: '' }]) expect((await handle(post('/submit', JSON.stringify({ id: ID, digest: DIGEST, initData, sid: newSid(), sealed: 'AAAA', ...broken })))).status).toBe(403);
	expect(asked).toEqual([]);
});

test('a host names the format secret only with a relay, and has no secret route without one', async () => {
	const { handle, without } = host();
	const formats = async (handler: typeof handle) => ((await (await handler(new Request(`${ORIGIN}/api/version`))).json()) as { formats: unknown[] }).formats;
	expect(await formats(handle)).toEqual([1, 'answers', 'roles', 'secret']);
	expect(await formats(without)).toEqual([1, 'answers', 'roles']);
	expect((await without(post('/state', '{}'))).status).toBe(404);
});
