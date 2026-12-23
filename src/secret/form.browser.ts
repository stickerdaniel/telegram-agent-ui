import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { ID, launchKey, UPLOAD_KEY } from '../view/fixtures.ts';
import { holds, newSid, pageOf, SPEC, until, viewWorker } from './fixtures.ts';
import { newForm, type SecretForm } from './form.ts';
import { registerForm } from './link.ts';
import type { RelayAnswer } from './relay.ts';

setDefaultTimeout(60_000);

const { hex, launch } = await launchKey();
const worker = viewWorker(hex);
const cleanups: (() => unknown)[] = [];
const auth = { Authorization: `Bearer ${UPLOAD_KEY}` };

const publish = async (view: unknown) =>
	expect((await fetch(`${worker.origin}/api/view/${ID}`, { method: 'PUT', headers: auth, body: JSON.stringify({ generation: 'g1', expiresAt: Date.now() + 86_400_000, media: [], view }) })).status).toBe(200);
const readView = async () => (await fetch(`${worker.origin}/api/view?v=${ID}`, { headers: { Authorization: `tma ${await launch()}` } })).json() as Promise<{ view: unknown }>;
const formats = async () => ((await (await fetch(`${worker.origin}/api/version`)).json()) as { formats: unknown[] }).formats;
const EARLIER = { v: 1, tabs: [{ label: 'A', content: { markdown: '# From the earlier host' } }] };

beforeAll(async () => {
	await worker.start({ relay: false });
	expect(await formats()).toEqual([1, 'answers', 'roles']);
	await publish(EARLIER);
	await worker.stop();
	await worker.start();
}, 300_000);
afterAll(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
	await worker.stop();
	worker.remove();
}, 60_000);

async function post(path: '/state' | '/submit', body: Record<string, unknown>): Promise<RelayAnswer> {
	return (await fetch(`${worker.origin}/secret${path}`, { method: 'POST', headers: { Origin: worker.origin }, body: JSON.stringify(body) })).json() as Promise<RelayAnswer>;
}

async function made(life?: number): Promise<SecretForm> {
	const form = await newForm(SPEC, Date.now(), life);
	expect(await registerForm(form, { origin: worker.origin, uploadKey: UPLOAD_KEY })).toBeUndefined();
	return form;
}
const signed = async (form: SecretForm) => ({ id: form.id, digest: form.digest, initData: await launch() });

async function holder(form: Pick<SecretForm, 'token'>, protocols = ['telegram-agent-ui.secret', form.token]) {
	const socket = new WebSocket(`${worker.origin.replace('http', 'ws')}/secret/hold`, protocols);
	const frames: { type: string; sid: string; sealed?: string }[] = [];
	let closed: number | undefined;
	socket.onmessage = ({ data }) => void frames.push(JSON.parse(String(data)));
	const opened = await new Promise<boolean>((resolve) => {
		socket.onopen = () => resolve(true);
		socket.onclose = ({ code }) => {
			closed = code;
			resolve(false);
		};
	});
	const close = () => socket.close();
	cleanups.push(close);
	return { opened, protocol: socket.protocol, frames, closed: () => closed, say: (type: string, sid: string) => socket.send(JSON.stringify({ type, sid })), close };
}

describe('the relay', () => {
	test('views of a host deployed before the relay open as before', async () => {
		expect((await readView()).view).toEqual(EARLIER);
		expect(await formats()).toEqual([1, 'answers', 'roles', 'secret']);
	});

	test('a holder gets one submission, the relay names one protocol, and a second submission learns when the form was used', async () => {
		const form = await made();
		const own = await holder(form);
		expect(own).toMatchObject({ opened: true, protocol: 'telegram-agent-ui.secret' });
		const body = await signed(form);
		expect(await post('/state', body)).toEqual({ state: 'open' });
		const [first, second] = [newSid(), newSid()];
		const held = post('/submit', { ...body, sid: first, sealed: 'AAAA' });
		await until(() => own.frames.length === 1, 10_000, 'the first submission');
		expect(await post('/submit', { ...body, sid: second, sealed: 'BBBB' })).toEqual({ state: 'busy' });
		own.say('received', first);
		expect(await held).toEqual({ state: 'received' });
		expect(own.frames).toEqual([{ type: 'submission', sid: first, sealed: 'AAAA' }, { type: 'confirmed', sid: first }]);
		const used = await post('/submit', { ...body, sid: second, sealed: 'BBBB' });
		expect(used).toEqual({ state: 'used', at: expect.any(Number) as never });
		expect(await post('/state', body)).toEqual(used);
		expect(await post('/submit', { ...body, sid: first, sealed: 'AAAA' })).toEqual({ state: 'received' });
		expect(own.frames).toHaveLength(2);
	});

	test('a token without a registered form attaches nothing, and a form nobody registered is denied', async () => {
		const stranger = await newForm(SPEC, Date.now());
		expect((await holder(stranger)).opened).toBe(false);
		expect(await post('/state', await signed(stranger))).toEqual({ state: 'denied' });
		const form = await made();
		expect((await holder(form, ['telegram-agent-ui.secret'])).opened).toBe(false);
		expect((await holder(form, [form.token])).opened).toBe(false);
		expect((await holder({ token: form.id })).opened).toBe(false);
	});

	test('a registered form keeps its end and its digest, and none lives longer than 24 hours', async () => {
		const form = await made();
		const host = { origin: worker.origin, uploadKey: UPLOAD_KEY };
		expect(await registerForm(form, host)).toBeUndefined();
		for (const change of [{ exp: form.exp + 60 }, { digest: (await newForm(SPEC, Date.now())).digest }]) expect(await registerForm({ ...form, ...change }, host)).toContain('HTTP 409');
		expect(await registerForm(await newForm(SPEC, Date.now(), 25 * 3600), host)).toContain('HTTP 409');
		expect(await registerForm(await newForm(SPEC, Date.now(), -1), host)).toContain('HTTP 409');
		expect(await registerForm(await newForm(SPEC, Date.now()), { ...host, uploadKey: 'another-key-0123456789' })).toContain('HTTP 401');
	});

	test('a changed form is denied and reaches no holder', async () => {
		const form = await made();
		const own = await holder(form);
		const changed = await newForm({ ...SPEC, title: 'Another title' }, Date.now());
		const body = await signed({ ...form, digest: changed.digest });
		expect(await post('/state', body)).toEqual({ state: 'denied' });
		expect(await post('/submit', { ...body, sid: newSid(), sealed: 'AAAA' })).toEqual({ state: 'denied' });
		expect(own.frames).toEqual([]);
	});

	test('without a holder the form is offline, a new holder replaces the old one, and after the end it is expired', async () => {
		const form = await made(8);
		const body = await signed(form);
		expect(await post('/state', body)).toEqual({ state: 'offline' });
		const first = await holder(form);
		const second = await holder(form);
		const sid = newSid();
		const held = post('/submit', { ...body, sid, sealed: 'AAAA' });
		await until(() => second.frames.length === 1, 5_000, 'the submission at the new holder');
		second.say('failed', sid);
		expect(await held).toEqual({ state: 'failed' });
		second.close();
		await until(() => second.closed() !== undefined, 5_000, 'the end of the new holder');
		expect(await post('/state', body)).toEqual({ state: 'offline' });
		const third = await holder(form);
		await until(() => Date.now() >= form.exp * 1000, 10_000, 'the end');
		expect(await post('/state', body)).toEqual({ state: 'expired' });
		expect(await post('/submit', { ...body, sid: newSid(), sealed: 'AAAA' })).toEqual({ state: 'expired' });
		expect(first.frames).toEqual([]);
		expect(third.frames).toEqual([]);
	});

	test('a holder that closes gets its close answered, and the form is offline again', async () => {
		const form = await made();
		const own = await holder(form);
		own.close();
		await until(() => own.closed() !== undefined, 5_000, 'the answer to the close');
		expect(own.closed()).not.toBe(1006);
		expect(await post('/state', await signed(form))).toEqual({ state: 'offline' });
	});

	test('the use of a form outlives a restart, and the storage holds its digest and no submission', async () => {
		const form = await made();
		const own = await holder(form);
		const sealed = await pageOf(form.r).sealed({ password: 'made-up-Value-42' });
		const body = await signed(form);
		const sid = newSid();
		const held = post('/submit', { ...body, sid, sealed });
		await until(() => own.frames.length === 1, 10_000, 'the submission');
		own.say('received', sid);
		expect(await held).toEqual({ state: 'received' });
		await worker.stop();
		const stored = Buffer.concat([...worker.stored(), Buffer.from(worker.log())]);
		await worker.start();
		expect(await post('/submit', { ...body, sid: newSid(), sealed })).toMatchObject({ state: 'used' });
		expect(holds(stored, Buffer.from(form.digest, 'base64url'))).toBe(true);
		for (const secret of [Buffer.from(sealed, 'base64url'), Buffer.from(form.token, 'base64url'), Buffer.from('made-up-Value-42')]) expect(holds(stored, secret)).toBe(false);
	});
});
