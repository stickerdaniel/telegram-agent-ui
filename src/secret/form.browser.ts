import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test as testInEveryShard } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContextOptions, chromium, type Page, webkit } from 'playwright-core';
import { defaultLabels } from '../core/types.ts';
import { ID, launchKey, ORIGIN, UPLOAD_KEY } from '../view/fixtures.ts';
import { test } from '../view/shard.browser.ts';
import { holds, newSid, pageOf, SPEC, until, viewWorker } from './fixtures.ts';
import { newForm, type SecretForm, type SecretSpec } from './form.ts';
import { registerForm } from './link.ts';
import { alive, type Machine, machine, parsed, textOf } from './machine.ts';
import { pageFiles } from './page.ts';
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
let browsers: Record<'chromium' | 'webkit', Browser>;
const EARLIER = { v: 1, tabs: [{ label: 'A', content: { markdown: '# From the earlier host' } }] };

beforeAll(async () => {
	browsers = { chromium: await chromium.launch(), webkit: await webkit.launch() };
	await worker.start({ relay: false });
	expect(await formats()).not.toContain('secret');
	await publish(EARLIER);
	await worker.stop();
	await worker.start();
}, 300_000);
afterAll(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
	await Promise.all(Object.values(browsers).map((browser) => browser.close()));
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
		expect(await formats()).toContain('secret');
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

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } satisfies BrowserContextOptions;
const COLOURS = { bg_color: '#102030', text_color: '#fefefe' };
const params = async (theme?: Record<string, string>) =>
	new URLSearchParams({ tgWebAppData: await launch(), tgWebAppVersion: '9.4', tgWebAppPlatform: 'ios', ...(theme ? { tgWebAppThemeParams: JSON.stringify(theme) } : {}) }).toString();
const linkOf = (form: Pick<SecretForm, 'r'>) => `${worker.origin}/secret?r=${form.r}`;

type Opening = { options?: BrowserContextOptions; before?: ((page: Page) => Promise<void>) | undefined; hash?: string };
async function openPage(url: string, { options = PHONE, before, hash }: Opening = {}) {
	const context = await browsers.webkit.newContext(options);
	cleanups.push(() => context.close().catch(() => {}));
	const page = await context.newPage();
	page.setDefaultTimeout(30_000);
	await page.addInitScript(() => {
		const events: string[] = [];
		Object.assign(window, { events, TelegramWebviewProxy: { postEvent: (type: string, data: string) => events.push(`${type} ${data}`) } });
	});
	await before?.(page);
	await page.goto(`${url}#${hash ?? (await params())}`);
	return {
		page,
		password: page.getByLabel('Password', { exact: true }),
		send: page.getByRole('button', { name: /^(Send|Try again)$/ }),
		says: (text: string, timeout = 30_000) => page.getByText(text).first().waitFor({ timeout }),
		alert: (text: string) => page.getByRole('alert').filter({ hasText: text }).waitFor(),
		focused: () => page.evaluate(() => document.activeElement?.textContent || document.activeElement?.getAttribute('name')),
		tell: (event: string, data: unknown) => page.evaluate(([event, data]) => (Reflect.get(window, 'TelegramGameProxy') as { receiveEvent(event: string, data: unknown): void }).receiveEvent(event, data), [event, data] as const),
		shown: () => page.evaluate(() => document.body.innerText.trim()),
		events: () => page.evaluate(() => Reflect.get(window, 'events') as string[]),
	};
}

async function forwarded(request: Request): Promise<Response> {
	const { pathname, search } = new URL(request.url);
	const headers = new Headers(request.headers);
	headers.delete('Host');
	if (headers.get('Origin') === new URL(request.url).origin) headers.set('Origin', worker.origin);
	const response = await fetch(`${worker.origin}${pathname}${search}`, { method: request.method, headers, ...(request.body ? { body: await request.arrayBuffer() } : {}) });
	const kept = [...response.headers].filter(([name]) => !/^(content-encoding|content-length|transfer-encoding)$/.test(name));
	return new Response(await response.arrayBuffer(), { status: response.status, headers: kept });
}

function wire() {
	const tokens: string[] = [];
	const cut = { holder: (_type: string): boolean => false, relay: (_type: string): boolean => false };
	const server = Bun.serve<{ protocols: string[]; up?: WebSocket; early: string[] }>({
		port: 0,
		hostname: '127.0.0.1',
		async fetch(request, self) {
			const { pathname } = new URL(request.url);
			if (pathname !== '/secret/hold') return forwarded(request);
			const protocols = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((part) => part.trim());
			tokens.push(protocols[1] ?? '');
			return self.upgrade(request, { data: { protocols, early: [] }, headers: { 'Sec-WebSocket-Protocol': protocols[0] ?? '' } }) ? undefined : new Response('no socket', { status: 400 });
		},
		websocket: {
			open(down) {
				const up = new WebSocket(`${worker.origin.replace('http', 'ws')}/secret/hold`, down.data.protocols);
				down.data.up = up;
				up.onopen = () => {
					for (const frame of down.data.early.splice(0)) up.send(frame);
				};
				up.onclose = () => down.terminate();
				up.onmessage = ({ data }) => {
					if (data !== 'pong' && cut.relay(JSON.parse(String(data)).type)) return down.terminate();
					down.send(String(data));
				};
			},
			message(down, data) {
				const frame = String(data);
				if (frame !== 'ping' && cut.holder(JSON.parse(frame).type)) return down.terminate();
				const { up, early } = down.data;
				if (up?.readyState === WebSocket.OPEN) up.send(frame);
				else early.push(frame);
			},
			close: (down) => down.data.up?.close(),
		},
	});
	return { origin: `http://127.0.0.1:${server.port}`, tokens, cut, stop: () => void server.stop(true) };
}

const requests: { at: Machine; id: string; values: string[]; tokens: string[] }[] = [];
async function asking() {
	const link = wire();
	const at = await machine(link.origin);
	cleanups.push(link.stop, at.stop);
	const asked = parsed(await at.ask().result);
	expect(asked).toMatchObject({ exit: 0, status: 'waiting' });
	const id = String(asked.id);
	const values: string[] = [];
	requests.push({ at, id, values, tokens: link.tokens });
	at.list();
	const form = await at.form();
	return {
		at,
		link,
		id,
		form,
		url: form.url.replace(ORIGIN, worker.origin),
		value(text = '') {
			const value = `made-up-${newSid()}${text}`;
			values.push(value);
			return value;
		},
		wait: async () => parsed(await at.secret('wait', id, '--seconds', '50')),
		used: async () => (await at.secret('run', id, '--env', 'V=password', '--', process.execPath, '-e', 'console.log(new Bun.CryptoHasher("sha256").update(process.env.V).digest("hex"))')).out.trim(),
	};
}
const sum = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

function secureHost() {
	const dir = mkdtempSync(join(tmpdir(), 'tau-tls-'));
	const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
	execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
	const tls = { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
	rmSync(dir, { recursive: true, force: true });
	const answers: string[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		tls,
		async fetch(request) {
			const { pathname } = new URL(request.url);
			const response = await forwarded(request);
			if (pathname.startsWith('/secret')) answers.push(`${request.method} ${pathname} ${request.headers.get('Origin')} ${response.status}`);
			return response;
		},
	});
	cleanups.push(() => server.stop(true));
	return { origin: `https://localhost:${server.port}`, answers };
}

describe('a page an agent published', () => {
	const telegram = (initData: string) =>
		`window.Telegram = { WebApp: { initData: ${JSON.stringify(initData)}, colorScheme: 'light', ready() {}, expand() {}, disableVerticalSwipes() {}, close() {}, isVersionAtLeast() { return true; }, setHeaderColor() {}, openLink() {}, openTelegramLink() {}, onEvent() {} } };`;

	test.each(['chromium', 'webkit'] as const)('reaches no form in %s: every request gets 403, and it can neither show nor read the form', async (engine) => {
		await publish({ v: 1, tabs: [{ label: 'A', content: { page: '<h1>Mock</h1>', script: true } }] });
		const { origin, answers } = secureHost();
		const form = await made();
		const own = await holder(form);
		const body = { ...(await signed(form)), exp: form.exp, sid: newSid(), sealed: 'AAAA' };
		const context = await browsers[engine].newContext({ ...PHONE, ignoreHTTPSErrors: true });
		cleanups.push(() => context.close().catch(() => {}));
		await context.route('https://telegram.org/**', (route) => route.fulfill({ contentType: 'text/javascript', body: telegram(body.initData) }));
		const tab = await context.newPage();
		await tab.goto(`${origin}/?v=${ID}#${await params()}`);
		const frame = await (await tab.locator('#panels iframe').elementHandle())?.contentFrame();
		if (!frame) throw new Error('the page of the agent is missing');
		await frame.waitForSelector('h1');
		const paths = ['/state', '/submit', '/open', '/hold', ''];
		const read = await frame.evaluate(
			async ([origin, paths, body, token]) => {
				const text = (response: Response) => response.text();
				const nothing = () => 'nothing';
				const out: string[] = [];
				for (const path of paths) out.push(await fetch(`${origin}/secret${path}`, { method: 'POST', body }).then(text, nothing));
				out.push(await fetch(`${origin}/secret`).then(text, nothing));
				out.push(
					await new Promise<string>((resolve) => {
						const socket = new WebSocket(`${origin.replace('https', 'wss')}/secret/hold`, ['telegram-agent-ui.secret', token]);
						socket.onopen = () => resolve('open');
						socket.onerror = () => resolve('nothing');
					}),
				);
				return out;
			},
			[origin, paths, JSON.stringify(body), form.token] as const,
		);
		expect(read).toEqual([...paths, 'page', 'socket'].map(() => 'nothing'));
		expect(answers.filter((answer) => answer.startsWith('POST'))).toEqual(paths.map((path) => `POST /secret${path} null 403`));
		expect(answers.filter((answer) => answer.startsWith('GET /secret/hold')).every((answer) => answer === 'GET /secret/hold null 403')).toBe(true);
		const before = answers.length;
		await frame.evaluate((src) => {
			const inner = document.createElement('iframe');
			inner.id = 'inner';
			inner.src = src;
			document.body.append(inner);
		}, `${origin}/secret?r=${form.r}`);
		await until(() => answers.length > before, 10_000, 'the request of the inner frame');
		await Bun.sleep(1_000);
		expect(answers.slice(before)).toEqual([expect.stringMatching(/^GET \/secret \w+ 200$/) as never]);
		expect(own.frames).toEqual([]);
		expect(await post('/state', await signed(form))).toEqual({ state: 'open' });
	});

	test('a socket of another origin attaches to no form', async () => {
		const form = await made();
		const offer = { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Protocol': `telegram-agent-ui.secret, ${form.token}` };
		expect((await fetch(`${worker.origin}/secret/hold`, { headers: { ...offer, Origin: 'null' } })).status).toBe(403);
		expect(await post('/state', await signed(form))).toEqual({ state: 'offline' });
	});
});

describe('the form', () => {
	test('a command gets the exact value typed in the page, and the form then says it was used', async () => {
		const asked = await asking();
		const form = await openPage(asked.url);
		await form.password.waitFor();
		expect(await form.page.getByRole('heading').textContent()).toBe(SPEC.title);
		const shown = await form.shown();
		for (const text of [SPEC.reason, 'Asked by CI runners', '23 h 59 min left', '2FA code (optional)', 'It forgets it after 2 h.']) expect(shown).toContain(text);
		expect(await form.password.getAttribute('type')).toBe('password');
		await form.send.click({ force: true });
		await form.alert(defaultLabels.secretMissing);
		expect(await form.focused()).toBe('password');
		const value = asked.value(' pässwörd "\\ 密码 🔑 ');
		await form.password.fill(value);
		await form.send.click();
		await form.says(defaultLabels.secretDoneNext);
		expect((await form.shown()).split(/\n+/)).toEqual(['C', 'Asked by CI runners', defaultLabels.secretDone, defaultLabels.secretDoneNext, 'Password', 'Sent', '2FA code', 'Left empty', 'Close']);
		expect(await form.focused()).toBe(defaultLabels.secretDone);
		expect(await form.page.locator('input').evaluateAll((all) => all.map((input) => (input as HTMLInputElement).value))).toEqual(['', '']);
		await form.page.getByRole('button', { name: 'Close' }).click();
		expect((await form.events()).filter((event) => /ready|expand|clos/.test(event))).toEqual(['web_app_ready {}', 'web_app_expand {}', 'web_app_setup_closing_behavior {"need_confirmation":true}', 'web_app_setup_closing_behavior {"need_confirmation":false}', 'web_app_close {}']);
		expect(await asked.wait()).toMatchObject({ exit: 0, status: 'received', fields: ['password'] });
		expect(await asked.used()).toBe(sum(value));
		expect(textOf(await asked.at.edited())).toContain('Received. It is forgotten after 2 h.');
		await form.page.reload();
		await form.says(defaultLabels.secretUsed);
		await form.says('Used at ');
	});

	test('nothing of the request shows before the relay says open, and no input is there', async () => {
		const form = await made();
		await holder(form);
		let answer = () => {};
		const held = new Promise<void>((resolve) => {
			answer = resolve;
		});
		const opened = await openPage(linkOf(form), {
			before: async (page) => {
				await page.route('**/secret/state', async (route) => {
					await held;
					await route.continue();
				});
			},
		});
		await opened.says('Loading');
		expect(await opened.shown()).toBe('Loading');
		expect(await opened.page.locator('input').count()).toBe(0);
		expect(await opened.page.content()).not.toContain(SPEC.title);
		answer();
		await opened.password.waitFor();
	});

	test('a form that is denied, used, expired, offline or outside Telegram shows that state alone', async () => {
		const unregistered = await newForm(SPEC, Date.now());
		const used = await made();
		const own = await holder(used);
		const sid = newSid();
		const sent = post('/submit', { ...(await signed(used)), sid, sealed: 'AAAA' });
		await until(() => own.frames.length === 1, 10_000, 'the submission');
		own.say('received', sid);
		await sent;
		const over = await made(2);
		await until(() => Date.now() > over.exp * 1000, 10_000, 'the end');
		const denied = [defaultLabels.secretDenied, defaultLabels.secretDeniedNext, 'Close'];
		const states: [string, (string | RegExp)[], string?][] = [
			[linkOf(unregistered), denied],
			[linkOf(await made()).replace(/.$/, (last) => (last === 'A' ? 'B' : 'A')), denied],
			[`${worker.origin}/secret`, denied],
			[linkOf(used), [defaultLabels.secretUsed, defaultLabels.secretUsedNext, /^Used at \d/, 'Close']],
			[linkOf(over), [defaultLabels.secretExpired, defaultLabels.secretExpiredNext, 'Close']],
			[linkOf(await made()), [defaultLabels.secretOffline, defaultLabels.secretOfflineNext]],
			[linkOf(await made()), [defaultLabels.secretOutside, defaultLabels.secretOutsideNext], ''],
		];
		for (const [url, lines, hash] of states) {
			const text = String(lines[0]);
			const opened = await openPage(url, hash === undefined ? {} : { hash });
			await opened.says(text);
			expect((await opened.shown()).split(/\n+/), text).toEqual(lines.map((line) => (typeof line === 'string' ? line : (expect.stringMatching(line) as never))));
			expect(await opened.focused(), text).toBe(text);
			expect(await opened.page.locator('input').count(), text).toBe(0);
			expect(await opened.page.content(), text).not.toContain(SPEC.title);
			await opened.page.context().close();
		}
	});

	test('a page opened while the holder is away shows the form once it is back', async () => {
		const form = await made();
		const opened = await openPage(linkOf(form));
		await opened.says(defaultLabels.secretOffline);
		await holder(form);
		await opened.password.waitFor();
		expect(await opened.shown()).not.toContain(defaultLabels.secretOffline);
	});

	test('without a holder a submission says offline, keeps the value and delivers it once one is back', async () => {
		const form = await made();
		const own = await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.fill('made-up');
		own.close();
		await until(() => own.closed() !== undefined, 5_000, 'the end of the holder');
		await opened.send.click();
		await opened.alert(`${defaultLabels.secretUnsent} ${defaultLabels.secretKept}`);
		expect(await opened.password.inputValue()).toBe('made-up');
		const back = await holder(form);
		await opened.send.click();
		await until(() => back.frames.length === 1, 10_000, 'the submission');
		back.say('received', back.frames[0]?.sid ?? '');
		await opened.says(defaultLabels.secretDoneNext);
	});

	test('a submission the holder cannot open keeps the value and can go again as a new one', async () => {
		const form = await made();
		const own = await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.fill('made-up');
		await opened.send.click();
		await until(() => own.frames.length === 1, 10_000, 'the submission');
		own.say('failed', own.frames[0]?.sid ?? '');
		await opened.alert(`${defaultLabels.secretRejected} ${defaultLabels.secretKept}`);
		expect(await opened.password.inputValue()).toBe('made-up');
		await opened.send.click();
		await until(() => own.frames.length === 2, 10_000, 'the second submission');
		expect(own.frames[1]?.sid).not.toBe(own.frames[0]?.sid ?? '');
	});

	test('a value over 4,000 characters is not sent, and the page says why', async () => {
		const form = await made();
		const own = await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.fill('x'.repeat(4001));
		await opened.send.click({ force: true });
		await opened.alert('At most 4000 characters');
		expect(own.frames).toEqual([]);
	});

	test('at its end an open form says expired and drops the value', async () => {
		const form = await made(25);
		await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.fill('made-up');
		await opened.says(defaultLabels.secretExpired);
		expect((await opened.shown()).split(/\n+/)).toEqual(['C', 'Asked by CI runners', defaultLabels.secretExpired, defaultLabels.secretExpiredNext, SPEC.title, defaultLabels.secretNotSent, 'Close']);
		expect(await opened.page.locator('input').first().evaluate((input) => (input as HTMLInputElement).value)).toBe('');
	});

	test('without an answer to a submission the page claims nothing at the end', async () => {
		const form = await made(45);
		const own = await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.fill('made-up');
		await opened.send.click();
		await opened.says(defaultLabels.secretUnknown);
		expect(await opened.password.inputValue()).toBe('made-up');
		await opened.send.click();
		await opened.says(defaultLabels.secretUnanswered, 60_000);
		expect(new Set(own.frames.map(({ sid }) => sid)).size).toBe(1);
	}, 120_000);

	test('a page whose relay stays away drops the value at the end', async () => {
		const form = await made(25);
		await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.fill('made-up');
		await opened.page.route(/\/secret\/(submit|state)$/, (route) => route.abort());
		await opened.send.click();
		await opened.says(defaultLabels.secretUnknown);
		await opened.says(defaultLabels.secretUnanswered);
		expect(await opened.page.locator('input').first().evaluate((input) => (input as HTMLInputElement).value)).toBe('');
	});

	const answered = (answer: { state: string }) => async (page: Page) => {
		await page.route('**/secret/state', (route) => route.fulfill({ json: { state: 'open' } }));
		await page.route('**/secret/submit', (route) => route.fulfill({ json: answer }));
	};
	const formOf = async (fields: SecretSpec['fields']) => linkOf(await newForm({ ...SPEC, fields }, Date.now()));

	test('a submission that is too large turns the button off until the value changes', async () => {
		const opened = await openPage(linkOf(await newForm(SPEC, Date.now())), { before: answered({ state: 'large' }) });
		await opened.password.fill('made-up');
		await opened.send.click();
		await opened.alert(`${defaultLabels.secretLarge} ${defaultLabels.secretKept}`);
		expect(await opened.send.isEnabled()).toBe(false);
		await opened.password.fill('made');
		expect(await opened.send.isEnabled()).toBe(true);
	});

	test('while the connection is gone the value stays, the alert stands still, and the page sends by itself afterwards', async () => {
		const form = await made();
		const own = await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.fill('made-up');
		await opened.page.route('**/secret/submit', (route) => route.abort('internetdisconnected'));
		await opened.send.click();
		await opened.alert(`${defaultLabels.secretUnknown} ${defaultLabels.secretKept}`);
		const code = opened.page.getByLabel('2FA code (optional)');
		await code.focus();
		const faintest = await opened.page.getByRole('alert').evaluate(
			(alert) =>
				new Promise<number>((resolve) => {
					const [from, seen] = [performance.now() + 1_000, [1]];
					const look = (now: number) => {
						if (now > from) seen.push(Number(getComputedStyle(alert).opacity));
						if (now < from + 7_000) requestAnimationFrame(look);
						else resolve(Math.min(...seen));
					};
					requestAnimationFrame(look);
				}),
		);
		expect(faintest).toBe(1);
		expect(await opened.focused()).toBe('code');
		expect(await opened.password.inputValue()).toBe('made-up');
		await opened.page.unroute('**/secret/submit');
		await until(() => own.frames.length === 1, 20_000, 'the submission');
		own.say('received', own.frames[0]?.sid ?? '');
		await opened.says(defaultLabels.secretDoneNext);
	});

	test('the keyboard leads through the fields and sends from the last one', async () => {
		const form = await made();
		const own = await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.pressSequentially('made-up');
		await opened.page.keyboard.press('Enter');
		expect(await opened.focused()).toBe('code');
		expect(own.frames).toEqual([]);
		await opened.page.keyboard.type('482913');
		await opened.page.keyboard.press('Enter');
		await until(() => own.frames.length === 1, 10_000, 'the submission');
		await opened.page.getByRole('status').filter({ hasText: defaultLabels.secretSending }).waitFor();
		own.say('received', own.frames[0]?.sid ?? '');
		await opened.says(defaultLabels.secretDoneNext);
		expect((await opened.shown()).split(/\n+/)).not.toContain(defaultLabels.secretEmpty);
	});

	test('a value shows on request, keeps the cursor in its field, and hides again once it is sent', async () => {
		const opened = await openPage(linkOf(await newForm(SPEC, Date.now())), { before: answered({ state: 'offline' }) });
		await opened.password.fill('made-up');
		await opened.page.getByRole('button', { name: 'Show Password', pressed: false }).tap();
		await opened.page.getByRole('button', { name: 'Show Password', pressed: true }).waitFor();
		expect(await opened.password.getAttribute('type')).toBe('text');
		expect(await opened.focused()).toBe('password');
		await opened.send.click();
		await opened.alert(defaultLabels.secretUnsent);
		expect(await opened.password.getAttribute('type')).toBe('password');
		expect(await opened.password.inputValue()).toBe('made-up');
		expect(await opened.page.getByRole('button', { name: 'Show 2FA code' }).count()).toBe(0);
	});

	test('a shown value hides when the page goes to the background, and stays in its field', async () => {
		const opened = await openPage(linkOf(await newForm(SPEC, Date.now())), { before: answered({ state: 'offline' }) });
		await opened.password.fill('made-up');
		await opened.page.getByRole('button', { name: 'Show Password', pressed: false }).tap();
		await opened.page.getByRole('button', { name: 'Show Password', pressed: true }).waitFor();
		await opened.password.evaluate(() => {
			Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await opened.page.getByRole('button', { name: 'Show Password', pressed: false }).waitFor();
		expect(await opened.password.getAttribute('type')).toBe('password');
		expect(await opened.password.inputValue()).toBe('made-up');
	});

	test('password managers, codes from a message and the right keys reach each field', async () => {
		const url = await formOf([
			{ name: 'email', label: 'Email' },
			{ name: 'password', label: 'Password', secret: true },
			{ name: 'zone', label: 'Zone' },
			{ name: 'code', label: 'Code', numeric: true },
		]);
		const opened = await openPage(url, { before: answered({ state: 'offline' }) });
		await opened.password.waitFor();
		const kinds = ['autocomplete', 'inputmode', 'enterkeyhint'] as const;
		expect(await opened.page.locator('input').evaluateAll((inputs, names) => inputs.map((input) => names.map((name) => input.getAttribute(name))), kinds)).toEqual([
			['username', 'email', 'next'],
			['current-password', null, 'next'],
			['off', null, 'next'],
			['one-time-code', 'numeric', 'send'],
		]);
	});

	test('a pasted code loses its separators, and a recovery code in its place stays whole', async () => {
		const opened = await openPage(linkOf(await newForm(SPEC, Date.now())), { before: answered({ state: 'offline' }) });
		const code = opened.page.getByLabel('2FA code (optional)');
		for (const [given, kept] of [['482 913', '482913'], [' 482-913\u00a0', '482913'], ['ab12-cd34 5', 'ab12-cd34 5']] as const) {
			await code.fill(given);
			expect(await code.inputValue()).toBe(kept);
		}
	});

	test('a killed holder leaves a button whose page says offline', async () => {
		const asked = await asking();
		process.kill(asked.at.holder(), 'SIGKILL');
		await until(() => !alive(asked.at.holder()), 10_000, 'the end of the holder');
		await (await openPage(asked.url)).says(defaultLabels.secretOffline);
	});
});

describe('interruptions', () => {
	async function interrupted(arrange: (link: ReturnType<typeof wire>) => ((page: Page) => Promise<void>) | undefined) {
		const asked = await asking();
		const before = arrange(asked.link);
		const form = await openPage(asked.url, { before });
		const value = asked.value();
		await form.password.fill(value);
		await form.send.click();
		await form.says(defaultLabels.secretDoneNext, 60_000);
		expect(await asked.wait()).toMatchObject({ status: 'received' });
		expect(await asked.used()).toBe(sum(value));
		return asked;
	}
	const first = (type: string) => {
		let hit = false;
		return (frame: string) => {
			if (hit || frame !== type) return false;
			hit = true;
			return true;
		};
	};

	test('a connection that drops before the acknowledgment: the next one brings it', async () => {
		const asked = await interrupted((link) => void (link.cut.holder = first('received')));
		expect(asked.link.tokens).toHaveLength(2);
	}, 120_000);

	test('a lost answer to the page: the retry with the same id gets it', async () => {
		const sids: string[] = [];
		await interrupted(() => async (page) => {
			await page.route('**/secret/submit', async (route) => {
				sids.push(route.request().postDataJSON().sid);
				if (sids.length > 1) return route.continue();
				await route.fetch();
				await route.abort();
			});
		});
		expect(sids).toHaveLength(2);
		expect(sids[1]).toBe(sids[0] ?? '');
	}, 120_000);

	test('a connection that drops before the confirmation, once and every time', async () => {
		await interrupted((link) => void (link.cut.relay = first('confirmed')));
		await interrupted((link) => void (link.cut.relay = (type) => type === 'confirmed'));
	}, 120_000);

	test('a relay restarted between the submission and the acknowledgment takes it afterwards', async () => {
		const form = await made();
		const own = await holder(form);
		const opened = await openPage(linkOf(form));
		await opened.password.fill('made-up');
		await opened.send.click();
		await until(() => own.frames.length === 1, 10_000, 'the submission');
		const sid = own.frames[0]?.sid ?? '';
		await worker.stop();
		await opened.says(defaultLabels.secretUnknown);
		await worker.start();
		const back = await holder(form);
		back.say('received', sid);
		await opened.says(defaultLabels.secretDoneNext, 60_000);
	}, 240_000);
});

describe('the page', () => {
	test('every answer below /secret carries the policy, and the page loads its own files alone', async () => {
		const loaded: string[] = [];
		const form = await made();
		await holder(form);
		const opened = await openPage(linkOf(form), { before: async (page) => {
				page.on('request', (request) => loaded.push(request.url()));
			} });
		await opened.password.waitFor();
		expect(loaded.every((url) => url.startsWith(`${worker.origin}/secret`))).toBe(true);
		const files = [...new Set(loaded.map((url) => new URL(url).pathname))].filter((path) => path !== '/secret/state').sort();
		expect(files).toEqual(['/secret', '/secret/page.css', '/secret/page.js', '/secret/seal.js', '/secret/session.js']);
		for (const path of [...files, '/secret/missing', '/secret/state']) {
			const { headers } = await fetch(`${worker.origin}${path}`);
			expect(headers.get('Content-Security-Policy'), path).toBe("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org");
			expect(headers.get('Cache-Control'), path).toBe('no-store');
			expect(headers.get('Referrer-Policy'), path).toBe('no-referrer');
			expect(headers.get('X-Content-Type-Options'), path).toBe('nosniff');
		}
	});

	test("it wears the user's Telegram colours, and without them those of the colour scheme", async () => {
		const form = await made();
		await holder(form);
		const colours = async (opening: Opening) => {
			const opened = await openPage(linkOf(form), opening);
			await opened.password.waitFor();
			return opened.page.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color, document.documentElement.className]);
		};
		expect(await colours({ hash: await params(COLOURS) })).toEqual(['rgb(16, 32, 48)', 'rgb(254, 254, 254)', 'dark']);
		expect((await colours({ hash: await params({ bg_color: '#ffffff', text_color: 'red; }' }) }))[2]).toBe('');
		expect((await colours({ options: { ...PHONE, colorScheme: 'dark' } }))[2]).toBe('dark');
	});

	const NIGHT = { bg_color: '#000000', secondary_bg_color: '#000000', section_bg_color: '#1c1c1d', text_color: '#ffffff' };
	const looks = (page: Page) => page.evaluate(() => [document.body, document.querySelector('input')?.parentElement as HTMLElement].map((node) => getComputedStyle(node).backgroundColor));

	test('a change of the Telegram colours reaches the open form and the header around it, and typed text stays', async () => {
		const form = await made();
		await holder(form);
		const opened = await openPage(linkOf(form), { hash: await params({ bg_color: '#ffffff', secondary_bg_color: '#efeff4', text_color: '#000000' }) });
		await opened.password.fill('made-up');
		expect(await looks(opened.page)).toEqual(['rgb(255, 255, 255)', 'rgb(239, 239, 244)']);
		expect(await opened.events()).toContain('web_app_set_header_color {"color":"#ffffff"}');
		await opened.tell('theme_changed', { theme_params: { ...COLOURS, secondary_bg_color: '#203040' } });
		expect(await looks(opened.page)).toEqual(['rgb(16, 32, 48)', 'rgb(32, 48, 64)']);
		expect(await opened.page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');
		expect((await opened.events()).at(-1)).toMatch(/^web_app_set_\w+_color \{"color":"#102030"\}$/);
		expect(await opened.password.inputValue()).toBe('made-up');
	});

	test('the fields stand out on the night theme of the iPhone, whose two backgrounds are the same', async () => {
		const form = await made();
		await holder(form);
		const { section_bg_color: _section, ...flat } = NIGHT;
		for (const theme of [NIGHT, flat]) {
			const opened = await openPage(linkOf(form), { hash: await params(theme) });
			await opened.password.waitFor();
			const [page, field] = await looks(opened.page);
			expect(page).toBe('rgb(0, 0, 0)');
			expect(field).not.toBe(page);
		}
	});

	test("the button wears the primary colour of the host's theme", async () => {
		const files = pageFiles({ labels: defaultLabels, theme: { theme: { primary: '#0f766e' }, light: { background: '#fbfaf5' } } });
		const server = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch(request) {
				const path = new URL(request.url).pathname.slice('/secret'.length);
				const file = files.get(path);
				return file ? new Response(file.body, { headers: { 'Content-Type': file.type } }) : Response.json({ state: 'open' });
			},
		});
		cleanups.push(() => server.stop(true));
		const opened = await openPage(`http://127.0.0.1:${server.port}/secret?r=${(await newForm(SPEC, Date.now())).r}`, { hash: await params({ bg_color: '#ffffff', button_color: '#112233' }) });
		await opened.send.waitFor();
		expect(await opened.send.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe('rgb(15, 118, 110)');
		expect((await looks(opened.page))[0]).toBe('rgb(251, 250, 245)');
	});

	const FOUR = {
		...SPEC,
		title: 'Cloudflare-login-and-API-token-for-the-production-zones-2024',
		fields: ['a', 'b', 'c', 'd'].map((name) => ({ name, label: `${name}assword of the account that owns the production zone, x2024`, secret: true })),
	} satisfies SecretSpec;

	const seen = (page: Page, selector: string) =>
		page.locator(selector).evaluateAll((nodes) => {
			const visual = window.visualViewport ?? { offsetTop: 0, height: innerHeight };
			return nodes
				.filter((node) => node.checkVisibility())
				.map((node) => {
					const { x, y, width, height } = node.getBoundingClientRect();
					const top = document.elementFromPoint(x + width / 2, y + height / 2);
					return x >= 0 && x + width <= innerWidth && y >= visual.offsetTop && y + height <= visual.offsetTop + visual.height && width >= 44 && height >= 44 && (node === top || node.contains(top));
				});
		});

	async function seenSoon(page: Page, selector: string) {
		for (let tries = 0; tries < 50 && !(await seen(page, selector)).every(Boolean); tries++) await page.waitForTimeout(100);
		return seen(page, selector);
	}

	async function raiseKeyboard(page: Page, how: 'shrinks' | 'covers', width: number, room: number) {
		if (how === 'shrinks') return page.setViewportSize({ width, height: room });
		await page.evaluate((height) => {
			Object.assign(window.visualViewport as object, { height, offsetTop: 40 });
			window.visualViewport?.dispatchEvent(new Event('resize'));
		}, room);
	}

	test.each([
		[390, 844, 460, 'shrinks'],
		[390, 844, 460, 'covers'],
		[320, 568, 240, 'shrinks'],
		[320, 568, 240, 'covers'],
		[740, 390, 128, 'shrinks'],
		[740, 390, 128, 'covers'],
	] as const)('at %i x %i a keyboard that leaves %i px and %s the page hides neither the field in use nor the button', async (width, height, room, how) => {
		const errors: string[] = [];
		const opened = await openPage(linkOf(await newForm(FOUR, Date.now())), {
			options: { ...PHONE, viewport: { width, height } },
			before: async (page) => {
				page.on('pageerror', ({ message }) => errors.push(message));
				await page.route('**/secret/state', (route) => route.fulfill({ json: { state: 'open' } }));
				await page.route('**/secret/submit', (route) => route.fulfill({ json: { state: 'offline' } }));
				if (how === 'covers') await page.addInitScript(() => Object.defineProperty(window, 'visualViewport', { value: Object.assign(new EventTarget(), { scale: 1, offsetTop: 0, height: innerHeight }) }));
			},
		});
		const { page, send } = opened;
		await page.locator('input').first().waitFor();
		const wide = () => page.evaluate(() => [document.documentElement, ...document.querySelectorAll('main *')].some((node) => node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX !== 'visible' && node.tagName !== 'INPUT' && node.getAttribute('role') !== 'status'));
		expect(await wide()).toBe(false);
		await page.locator('input').last().focus();
		await raiseKeyboard(page, how, width, room);
		for (const input of await page.locator('input').all()) {
			await input.focus();
			await input.fill('made-up');
			const name = await input.getAttribute('name');
			expect(await seenSoon(page, 'input:focus, #send'), String(name)).toEqual([true, true]);
			expect(await input.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
		}
		expect(await wide()).toBe(false);
		await send.click();
		await opened.alert(defaultLabels.secretUnsent);
		await page.locator('input').nth(1).focus();
		expect(await seenSoon(page, '#send')).toEqual([true]);
		expect(await wide()).toBe(false);
		expect(errors).toEqual([]);
	});

	test('a phone that turns leaves every label above its value', async () => {
		const errors: string[] = [];
		const { page } = await openPage(linkOf(await newForm(FOUR, Date.now())), {
			options: { ...PHONE, viewport: { width: 844, height: 390 } },
			before: async (page) => {
				page.on('pageerror', ({ message }) => errors.push(message));
				await page.route('**/secret/state', (route) => route.fulfill({ json: { state: 'open' } }));
			},
		});
		await page.locator('input').first().waitFor();
		const labels = () =>
			page.locator('label').evaluateAll((all) =>
				all.map((label) => {
					const input = (label as HTMLLabelElement).control as HTMLElement;
					const { bottom, height } = label.getBoundingClientRect();
					return { height, apart: bottom <= input.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(input).paddingTop) };
				}),
			);
		const wide = await labels();
		await page.setViewportSize({ width: 390, height: 844 });
		await page.waitForTimeout(500);
		const narrow = await labels();
		expect(narrow.every(({ height }, index) => height > (wide[index]?.height ?? 0))).toBe(true);
		expect([...wide, ...narrow].every(({ apart }) => apart)).toBe(true);
		expect(errors).toEqual([]);
	});

	test('the page keeps clear of the safe areas and the header buttons that Telegram names', async () => {
		const form = await made();
		await holder(form);
		const opened = await openPage(linkOf(form), { options: { ...PHONE, viewport: { width: 740, height: 390 } } });
		await opened.password.waitFor();
		for (const area of ['theme', 'safe_area', 'content_safe_area']) expect(await opened.events()).toContain(`web_app_request_${area} {}`);
		const edges = () =>
			opened.page.evaluate(() => {
				const boxes = [...document.querySelectorAll('main p, h1, input, button')].filter((node) => node.checkVisibility() && node.getAttribute('role') !== 'status').map((node) => node.getBoundingClientRect());
				return [Math.min(...boxes.map(({ top }) => top)), Math.min(...boxes.map(({ left }) => left)), innerWidth - Math.max(...boxes.map(({ right }) => right)), innerHeight - (document.querySelector('#send') as Element).getBoundingClientRect().bottom] as const;
			});
		await opened.tell('safe_area_changed', { top: 20, bottom: 21, left: 120, right: 130 });
		await opened.page.evaluate(() => (Reflect.get(window, 'Telegram') as { WebView: { receiveEvent(event: string, data: unknown): void } }).WebView.receiveEvent('content_safe_area_changed', { top: 46, bottom: 0, left: 0, right: 0 }));
		const [top, left, right, bottom] = await edges();
		expect(top).toBeGreaterThanOrEqual(66);
		expect(left).toBeGreaterThanOrEqual(120);
		expect(right).toBeGreaterThanOrEqual(130);
		expect(bottom).toBeGreaterThanOrEqual(21);
	});

	test('in Telegram Web the form hears its colours from web.telegram.org alone and closes through it', async () => {
		const { origin } = secureHost();
		const form = await made();
		const own = await holder(form);
		const context = await browsers.webkit.newContext({ ...PHONE, ignoreHTTPSErrors: true });
		cleanups.push(() => context.close().catch(() => {}));
		const outer = `<body><iframe id="form" style="width:380px;height:700px" src="${origin}/secret?r=${form.r}#${(await params({ bg_color: '#ffffff' })).replaceAll('&', '&amp;')}"></iframe><script>window.heard = []; addEventListener('message', ({ data }) => heard.push(data));</script>`;
		await context.route('https://web.telegram.org/**', (route) => route.fulfill({ contentType: 'text/html', body: outer }));
		const page = await context.newPage();
		await page.goto('https://web.telegram.org/k/');
		const inner = page.frameLocator('#form');
		await inner.getByLabel('Password', { exact: true }).fill('made-up');
		const paint = (colour: string) => page.evaluate((colour) => (document.querySelector('iframe') as HTMLIFrameElement).contentWindow?.postMessage(JSON.stringify({ eventType: 'theme_changed', eventData: { theme_params: { bg_color: colour } } }), '*'), colour);
		const background = () => inner.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor);
		await inner.locator('body').evaluate(() => window.postMessage(JSON.stringify({ eventType: 'theme_changed', eventData: { theme_params: { bg_color: '#ff0000' } } }), '*'));
		await page.waitForTimeout(300);
		expect(await background()).toBe('rgb(255, 255, 255)');
		await paint('#102030');
		await inner.locator('html.dark').waitFor();
		expect(await background()).toBe('rgb(16, 32, 48)');
		await inner.getByRole('button', { name: 'Send' }).click();
		await until(() => own.frames.length === 1, 10_000, 'the submission');
		own.say('received', own.frames[0]?.sid ?? '');
		await inner.getByRole('button', { name: 'Close' }).click();
		await page.waitForFunction(() => (Reflect.get(window, 'heard') as string[]).includes(JSON.stringify({ eventType: 'web_app_close', eventData: {} })));
	});
});

testInEveryShard('no value, id, token or private key of any request above is in an output, a file, an argument list, a request to Telegram, a log or the storage of the relay', async () => {
	await worker.stop();
	const stored = Buffer.concat([...worker.stored(), Buffer.from(worker.log())]);
	const texts = requests.flatMap(({ at }) => [...at.outputs, ...at.lists, ...at.server.received.map(({ payload }) => JSON.stringify(payload))]);
	const everywhere = Buffer.concat([stored, ...requests.flatMap(({ at }) => at.files()), Buffer.from(texts.join('\n'))]);
	for (const known of [SPEC.reason, 'holder', 'Received. It is forgotten']) expect(everywhere.includes(known), known).toBe(true);
	const count = { values: 0, tokens: 0 };
	for (const { at, id, values, tokens } of requests) {
		expect(at.privateKey()).toHaveLength(43);
		for (const secret of [at.privateKey(), id, ...tokens]) expect(holds(everywhere, Buffer.from(secret, 'base64url'))).toBe(false);
		for (const value of values) expect(holds(everywhere, Buffer.from(value))).toBe(false);
		count.values += values.length;
		count.tokens += tokens.length;
	}
	expect(count.values).toBeGreaterThan(0);
	expect(count.tokens).toBeGreaterThan(0);
});
