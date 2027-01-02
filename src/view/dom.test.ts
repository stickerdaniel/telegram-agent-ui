import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { Window } from 'happy-dom';
import { mergeLabels } from '../core/labels.ts';
import { groupViewUrl } from '../core/render.ts';
import type { Labels } from '../core/types.ts';
import { BOT, ID, launchKey, MEDIA, MEDIA_KEY, memoryStorage, ORIGIN, UPLOAD_KEY, USER } from './fixtures.ts';
import { viewClient } from './client.ts';
import { createViewHandler } from './handler.ts';
import { MEDIA_WAIT, PLACEHOLDER_SVG } from './media.ts';
import { SHELL_SCRIPT } from './shell.ts';

MEDIA_WAIT.window = 200;
MEDIA_WAIT.pause = 50;

const windows: Window[] = [];
afterEach(async () => {
	setSystemTime();
	for (const window of windows.splice(0)) await window.happyDOM.close();
});

const { hex, launch } = await launchKey();

async function until<T>(read: () => T | null | undefined | false): Promise<T> {
	for (const end = Date.now() + 5_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 10))) {
		const value = read();
		if (value) return value;
	}
	throw new Error('the shell did not get there within 5 s');
}

const BINDING = { options: [{ index: 0, label: 'Keep notes', tab: 'Notes' }, { index: 1, label: 'Use mock', tab: 'Mock' }], once: false };

const NOTES_AND_MOCK = {
	media: [{ type: 'image/png', bytes: MEDIA.png }],
	tabs: [
		{ label: 'Notes', content: { markdown: '# Notes\n\n<script>alert(1)</script>\n\n| Image |\n| --- |\n| ![shot](a\\|b.png) |\n\n`![example](a|b.png)`', media: { 'a|b.png': 0 } } },
		{ label: 'Mock', content: { page: '<h1>Mock</h1><img src="media:0">' } },
	],
};

async function openShell(
	path: string,
	hidden = (key: string, read: number) => key === `c:${ID}:ask1` && read === 1,
	options: { binding?: unknown; picks?: unknown; body?: unknown; expiresAt?: number; initData?: string; diff?: boolean; client?: { platform: string; version: string }; published?: { media: { type: string; bytes: Uint8Array<ArrayBuffer> }[]; tabs: unknown[] }; labels?: Partial<Labels> } = {},
) {
	const published = options.published ?? NOTES_AND_MOCK;
	const memory = memoryStorage({ hidden });
	const handle = createViewHandler({ storage: memory.storage, botId: BOT, allowedUsers: [USER], uploadKey: UPLOAD_KEY, mediaKey: MEDIA_KEY, publicKey: hex, ...(options.labels ? { labels: options.labels } : {}) });
	const expiresAt = options.expiresAt ?? Date.now() + 7 * 86_400_000;
	const upload = (target: string, body: string | Uint8Array<ArrayBuffer>, type = 'application/json') =>
		handle(new Request(`${ORIGIN}${target}`, { method: 'PUT', headers: { Authorization: `Bearer ${UPLOAD_KEY}`, 'Content-Type': type }, body }));
	for (const [index, { type, bytes }] of published.media.entries()) expect((await upload(`/api/media/${ID}/g1/${index}?e=${expiresAt}`, bytes, type)).status).toBe(200);
	const view = { v: 1, title: 'Release 0.1', tabs: [...published.tabs, ...(options.diff ? [{ label: 'Diff', content: { diff: '+a' } }] : [])] };
	const media = published.media.map(({ type, bytes }) => ({ type, size: bytes.byteLength }));
	expect((await upload(`/api/view/${ID}`, JSON.stringify({ generation: 'g1', expiresAt, media, view }))).status).toBe(200);
	const body = options.body ?? { markdown: 'Ship **it**?' };
	expect((await upload(`/api/view/${ID}/context/ask1`, JSON.stringify(options.binding || options.picks ? { body, choice: options.binding, picks: options.picks } : body))).status).toBe(200);

	const window = new Window({ url: `${ORIGIN}${path}#tgWebAppData=x`, settings: { disableIframePageLoading: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
	windows.push(window);
	const html = await (await handle(new Request(`${ORIGIN}${path}`))).text();
	const inline = `<script>${SHELL_SCRIPT}</script>`;
	expect(html).toContain(inline);
	window.document.body.innerHTML = (/<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? '').replace(inline, '');

	const app = {
		initData: options.initData ?? (await launch()),
		colorScheme: 'light',
		calls: [] as string[],
		handlers: new Map<string, () => void>(),
		ready: () => void app.calls.push('ready'),
		expand: () => void app.calls.push('expand'),
		disableVerticalSwipes: () => void app.calls.push('disableVerticalSwipes'),
		...(options.client ? { platform: options.client.platform, isVersionAtLeast: (version: string) => Number(options.client?.version) >= Number(version), requestFullscreen: () => void app.calls.push('requestFullscreen') } : {}),
		close: () => void app.calls.push('close'),
		openLink: (url: string) => void app.calls.push(`openLink ${url}`),
		openTelegramLink: (url: string) => void app.calls.push(`openTelegramLink ${url}`),
		onEvent: (name: string, handler: () => void) => void app.handlers.set(name, handler),
	};
	Object.assign(window, { Telegram: { WebApp: app } });
	const requests: string[] = [];
	const answers: number[] = [];
	let offline = false;
	let lost = false;
	const fetchHost = async (url: string, init?: RequestInit) => {
		requests.push(url);
		if (offline) throw new TypeError('Load failed');
		const scripted = url.startsWith('/api/answer') ? answers.shift() : undefined;
		if (scripted !== undefined) return Response.json({ error: 'scripted' }, { status: scripted });
		const response = await handle(new Request(new URL(url, ORIGIN).href, init));
		if (!lost || !url.startsWith('/api/answer')) return response;
		lost = false;
		throw new TypeError('Load failed');
	};
	const timeout = (run: () => void, ms: number) => (ms > 10_000 ? 0 : setTimeout(run, 0));
	const globals = { window, document: window.document, location: window.location, history: window.history, fetch: fetchHost, getComputedStyle: window.getComputedStyle.bind(window), DOMParser: window.DOMParser, setTimeout: timeout, clearTimeout };
	new Function(...Object.keys(globals), SHELL_SCRIPT)(...Object.values(globals));
	return { window, document: window.document, app, requests, memory, fetchHost, views: viewClient({ origin: ORIGIN, uploadKey: UPLOAD_KEY, fetch: handle }), answer: (status: number) => void answers.push(status), offline: (value: boolean) => void (offline = value), lose: () => void (lost = true) };
}

const objectKey = `m:${ID}:g1:0`;
const placeholderUrl = `data:image/svg+xml,${encodeURIComponent(PLACEHOLDER_SVG)}`;

type Posted = { type: string; html?: string; css?: string };
function answered(shell: Awaited<ReturnType<typeof openShell>>, frame: object): Posted[] {
	const posted: Posted[] = [];
	const source = { postMessage: (message: Posted) => void posted.push(message) };
	Object.defineProperty(frame, 'contentWindow', { configurable: true, value: source });
	const event = new shell.window.Event('message');
	Object.assign(event, { source, data: { type: 'view-ready' } });
	shell.window.dispatchEvent(event);
	return posted;
}

const pillsOf = async (tabs: { label: string; role?: string; recommended?: true }[], query = '') => {
	const shell = await openShell(`/?v=${ID}${query}`, () => false, { published: { media: [], tabs: tabs.map((tab) => ({ ...tab, content: { markdown: tab.label } })) } });
	const buttons = await until(() => {
		const found = [...shell.document.querySelectorAll('#tabs [role="tab"]')];
		return found.length === tabs.length && found;
	});
	return buttons.map((button) => [button.querySelector('b')?.textContent ?? null, button.querySelector('span')?.textContent, button.getAttribute('aria-description'), button.getAttribute('aria-selected')]);
};

test('the options of a view get letters in order, a comparison gets none, and the recommended option opens first', async () => {
	const tabs = [{ label: 'Before', role: 'comparison' }, { label: 'Footer: small', role: 'option' }, { label: 'Now', role: 'comparison' }, { label: 'Wide', role: 'option', recommended: true }] as const;
	expect(await pillsOf([...tabs])).toEqual([
		[null, 'Before', null, 'false'],
		['A', 'Footer: small', null, 'false'],
		[null, 'Now', null, 'false'],
		['B', 'Wide', 'Recommended', 'true'],
	]);
	expect((await pillsOf([...tabs], '&t=Now')).map((pill) => pill[3])).toEqual(['false', 'false', 'true', 'false']);
});

test('a single option shows its letter and the recommendation', async () => {
	expect(await pillsOf([{ label: 'Wide', role: 'option', recommended: true }])).toEqual([['A', 'Wide', 'Recommended', 'true']]);
});

test('a view without roles shows each label as it is', async () => {
	expect((await pillsOf([{ label: 'A' }, { label: 'C: Soft Shadow' }, { label: 'Summary' }])).map(([letter, label]) => [letter, label])).toEqual([[null, 'A'], [null, 'C: Soft Shadow'], [null, 'Summary']]);
});

test('a chosen option is marked by its letter and label, beside a comparison of the same text', async () => {
	const tabs = [{ label: 'A: Footer', role: 'comparison' }, { label: 'Footer', role: 'option', recommended: true }] as const;
	expect((await pillsOf([...tabs], '&r=&c=A%3A%20Footer')).map((pill) => pill[2])).toEqual([null, 'Recommended, Chosen']);
	expect((await pillsOf([...tabs], '&r=&c=Footer')).map((pill) => pill[2])).toEqual([null, 'Recommended']);
});

test('the recommendation opens first and a chat answer stays marked when the view reloads', async () => {
	const tabs = ['Cards', 'Banner', 'Links'].map((label) => ({ label, content: { markdown: label }, role: 'option', ...(label === 'Banner' ? { recommended: true } : {}) }));
	const open = (path: string) => openShell(path, () => false, { published: { media: [], tabs } });
	const current = (document: Window['document']) => until(() => document.querySelector('#tabs [aria-selected="true"]'));
	const first = await open(`/?v=${ID}&q=ask1`);
	expect((await current(first.document)).textContent).toBe('B Banner');
	expect((await current(first.document)).getAttribute('aria-description')).toBe('Recommended');
	expect((await until(() => first.document.querySelector('#question'))).textContent).toContain('Ship it?');

	const after = await open(`/?v=${ID}&q=ask1&r=&c=A%3A%20Cards`);
	expect((await current(after.document)).textContent).toBe('A Cards');
	const reloaded = await open(after.window.location.pathname + after.window.location.search);
	expect((await current(reloaded.document)).textContent).toBe('A Cards');
	expect([...reloaded.document.querySelectorAll('#tabs [role="tab"]')].map((tab) => [tab.textContent, tab.getAttribute('aria-description')])).toEqual([
		['A Cards', 'Chosen'], ['B Banner', 'Recommended'], ['C Links', null],
	]);
	expect((await until(() => reloaded.document.querySelector('#question'))).textContent).toContain('Ship it?');
});

test('the served shell sends a page to its sandboxed frame once the frame is ready, on the tab of t', async () => {
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`);
	const frame = await until(() => shell.document.querySelector('iframe'));
	expect(frame.getAttribute('src')).toStartWith('/frame');
	expect(frame.getAttribute('sandbox')).toContain('allow-scripts');
	expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
	const [sent] = answered(shell, frame);
	expect(sent?.html).toMatch(new RegExp(`<h1>Mock</h1><img src="${ORIGIN}/m/${ID}/g1/0\\?e=\\d+&s=[A-Za-z0-9_-]{43}">$`));
	expect(shell.requests[0]).toBe(`/api/view?v=${ID}&q=ask1`);
	expect(shell.window.location.hash).toBe('');
	expect([...shell.document.querySelectorAll('#tabs [role="tab"]')].map((button) => [button.textContent, button.getAttribute('aria-selected')])).toEqual([
		['Notes', 'false'],
		['Mock', 'true'],
	]);
	const notes = await until(() => shell.document.querySelector('.markdown'));
	expect(notes.textContent).toContain('<script>alert(1)</script>');
	expect(notes.querySelector('script')).toBeNull();
	expect(notes.querySelector('td img')?.getAttribute('src')).toStartWith(`${ORIGIN}/m/${ID}/g1/0?`);
	expect(notes.querySelectorAll('img')).toHaveLength(1);
	expect(notes.querySelector('p > code')?.textContent).toBe('![example](a|b.png)');
});

test("a page's image whose load misses the object after the probe found it gets the placeholder image from the host", async () => {
	const shell = await openShell(`/?v=${ID}&t=Mock`, (key, read) => key === objectKey && read >= 2);
	const frame = await until(() => shell.document.querySelector('iframe'));
	const source = /<img src="([^"]+)">$/.exec(answered(shell, frame)[0]?.html ?? '')?.[1] ?? '';
	expect(source).toStartWith(`${ORIGIN}/m/${ID}/g1/0?`);
	const loaded = await shell.fetchHost(source.replaceAll('&amp;', '&'));
	expect(loaded.status).toBe(200);
	expect(loaded.headers.get('Content-Type')).toBe('image/svg+xml');
	expect(loaded.headers.get('Cache-Control')).toBe('no-store');
	expect(await loaded.text()).toBe(PLACEHOLDER_SVG);
	expect(shell.memory.reads.get(objectKey)).toBeGreaterThanOrEqual(2);
});

test('an object the probe already misses shows as a placeholder and a line with Try again, in Markdown and in a page', async () => {
	const shell = await openShell(`/?v=${ID}&t=Mock`, (key) => key === objectKey);
	const frame = await until(() => shell.document.querySelector('iframe'));
	expect(answered(shell, frame)[0]?.html).toEndWith(`<img src="${placeholderUrl}#0">`);
	const notes = await until(() => shell.document.querySelector('.markdown img'));
	expect(notes.getAttribute('src')).toBe(placeholderUrl);
	for (const line of ['.markdown .notice', '#stage > .notice']) {
		expect(shell.document.querySelector(line)?.textContent).toBe(labels.viewMediaError + labels.viewRetry);
		shell.document.querySelector(line)?.querySelector('button')?.click();
		await until(() => shell.document.querySelector(line)?.textContent === labels.viewMediaGone);
	}
});

test('an image on another site that still fails while the host answers loses its button, and keeps it while the phone is offline', async () => {
	const shell = await openShell(`/?v=${ID}`, () => false, { published: { media: [], tabs: [{ label: 'Notes', content: { markdown: '![shot](https://example.com/shot.png)' } }] } });
	const line = () => shell.document.querySelector('.markdown .notice');
	const fail = async () => (await until(() => shell.document.querySelector('.markdown img[src^="https:"]'))).dispatchEvent(new shell.window.Event('error'));
	await fail();
	for (const offline of [true, false]) {
		shell.offline(offline);
		expect(line()?.textContent).toBe(labels.viewMediaError + labels.viewRetry);
		line()?.querySelector('button')?.click();
		if (offline) await until(() => line()?.textContent === labels.viewMediaError + labels.viewRetry);
	}
	await fail();
	expect(line()?.textContent).toBe(labels.viewMediaGone);
});

test('a view that is deleted says so without a button, also after coming back to it', async () => {
	const gone = await openShell(`/?v=${'B'.repeat(22)}`);
	setSystemTime(new Date(Date.now() + 11_000));
	await until(() => gone.document.querySelector('.state')?.textContent === labels.viewGone);
	setSystemTime();
	gone.app.handlers.get('activated')?.();
	expect(gone.document.querySelector('.state')?.textContent).toBe(labels.viewGone);
});

test('a gallery tab draws its images and an mp4 video that plays inline, each caption as text, and the video seeks through Range', async () => {
	const missingKey = `m:${ID}:g1:2`;
	const shell = await openShell(`/?v=${ID}&t=Shots`, (key) => key === missingKey, {
		published: {
			media: [
				{ type: 'image/png', bytes: MEDIA.png },
				{ type: 'video/mp4', bytes: MEDIA.mp4 },
				{ type: 'image/jpeg', bytes: MEDIA.jpeg },
			],
			tabs: [
				{ label: 'Diff', content: { diff: '+a' } },
				{ label: 'Shots', content: { gallery: [{ media: 0, type: 'image/png', caption: 'Before <b>x</b>' }, { media: 1, type: 'video/mp4', caption: 'The run' }, { media: 2, type: 'image/jpeg' }] } },
			],
		},
	});
	const gallery = await until(() => shell.document.querySelector('.gallery'));
	expect([...shell.document.querySelectorAll('#tabs [role="tab"]')].map((button) => button.getAttribute('aria-selected'))).toEqual(['false', 'true']);
	const figures = [...gallery.querySelectorAll('figure')];
	expect(figures.map((figure) => [figure.firstElementChild?.tagName, figure.querySelector('figcaption')?.textContent ?? null])).toEqual([
		['IMG', 'Before <b>x</b>'],
		['VIDEO', 'The run'],
		['IMG', null],
	]);
	expect(gallery.querySelector('b')).toBeNull();
	const [image, video, missing] = figures.map((figure) => figure.firstElementChild);
	expect(image?.getAttribute('src')).toStartWith(`${ORIGIN}/m/${ID}/g1/0?`);
	expect(missing?.getAttribute('src')).toBe(placeholderUrl);
	expect([video?.getAttribute('controls'), video?.getAttribute('playsinline'), video?.getAttribute('preload')]).toEqual(['', '', 'metadata']);
	expect(shell.document.querySelector('iframe')).toBeNull();

	const source = video?.getAttribute('src') ?? '';
	expect(source).toStartWith(`${ORIGIN}/m/${ID}/g1/1?`);
	const size = MEDIA.mp4.byteLength;
	for (const [range, start, end] of [
		['bytes=0-1', 0, 1],
		['bytes=16-', 16, size - 1],
	] as const) {
		const part = await shell.fetchHost(source, { headers: { Range: range } });
		expect(part.status, range).toBe(206);
		expect([part.headers.get('Content-Type'), part.headers.get('Accept-Ranges'), part.headers.get('Content-Range')], range).toEqual(['video/mp4', 'bytes', `bytes ${start}-${end}/${size}`]);
		expect(new Uint8Array(await part.arrayBuffer()), range).toEqual(MEDIA.mp4.slice(start, end + 1));
	}
});

test('a gallery video whose object goes missing after its probe shows the placeholder image and a line above its caption', async () => {
	const videoKey = `m:${ID}:g1:0`;
	const shell = await openShell(`/?v=${ID}`, (key, read) => key === videoKey && read > 1, {
		published: { media: [{ type: 'video/mp4', bytes: MEDIA.mp4 }], tabs: [{ label: 'Run', content: { gallery: [{ media: 0, type: 'video/mp4', caption: 'The run' }] } }] },
	});
	const video = await until(() => shell.document.querySelector('.gallery video'));
	const figure = video.parentElement;
	const loaded = await shell.fetchHost(video.getAttribute('src') ?? '', { headers: { Range: 'bytes=0-1' } });
	expect([loaded.status, loaded.headers.get('Content-Type'), await loaded.text()]).toEqual([200, 'image/svg+xml', PLACEHOLDER_SVG]);
	video.dispatchEvent(new shell.window.Event('error'));
	expect([...(figure?.children ?? [])].map((child) => child.tagName)).toEqual(['IMG', 'DIV', 'FIGCAPTION']);
	expect(figure?.querySelector('.notice')?.textContent).toBe(labels.viewMediaError + labels.viewRetry);
	expect(figure?.querySelector('img')?.getAttribute('src')).toBe(placeholderUrl);
	expect(figure?.querySelector('figcaption')?.textContent).toBe('The run');
	expect(shell.document.querySelector('.gallery video')).toBeNull();
});

test('a diff tab draws one text line per line of the diff, classed by its kind', async () => {
	const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-old <b>x</b>\n+new\n';
	const shell = await openShell(`/?v=${ID}`, undefined, { published: { media: [], tabs: [{ label: 'Diff', content: { diff } }] } });
	const drawn = await until(() => shell.document.querySelector('.diff'));
	expect([...drawn.children].map((line) => [line.className, line.textContent])).toEqual([
		['meta', 'diff --git a/x b/x'],
		['meta', '--- a/x'],
		['meta', '+++ b/x'],
		['hunk', '@@ -1,2 +1,2 @@'],
		['ctx', ' same'],
		['del', '-old <b>x</b>'],
		['add', '+new'],
	]);
	expect(drawn.querySelector('b')).toBeNull();
	expect(shell.document.querySelector('#tabs')).toBeNull();
});

test('a context that shows after the view adds a folded question above the pill row, with a chevron button that opens it', async () => {
	const shell = await openShell(`/?v=${ID}&q=ask1`);
	await until(() => shell.document.querySelector('iframe'));
	const question = await until(() => shell.document.querySelector('#question'));
	expect(question.querySelector('.context')?.textContent).toBe('Ship it?');
	expect(question.nextElementSibling?.id).toBe('tabs');
	const button = question.querySelector('#ask');
	expect([button?.tagName, button?.getAttribute('aria-label'), button?.getAttribute('aria-controls'), button?.getAttribute('aria-expanded')]).toEqual(['BUTTON', 'Question', 'question', 'false']);
	expect(button?.querySelector('svg')).not.toBeNull();
	button?.dispatchEvent(new shell.window.MouseEvent('click', { bubbles: true }));
	expect([button?.getAttribute('aria-expanded'), question.classList.contains('open')]).toEqual(['true', true]);
	expect(shell.memory.reads.get(`c:${ID}:ask1`)).toBe(2);
});

test.each([
	['ios', '8.0', true],
	['android', '9.1', true],
	['ios', '7.10', false],
	['tdesktop', '9.1', false],
	['macos', '9.1', false],
] as const)('a client on %s at version %s asks for fullscreen: %p', async (platform, version, fullscreen) => {
	const shell = await openShell(`/?v=${ID}&q=ask1`, undefined, { client: { platform, version } });
	await until(() => shell.document.querySelector('iframe'));
	expect(shell.app.calls.includes('requestFullscreen')).toBe(fullscreen);
});

test("a view without a choice shows no choice actions and closes through Telegram's own control, a theme change reaches the frame, and the view stays open until it expires", async () => {
	const expiresAt = Date.now() + 7 * 86_400_000;
	const shell = await openShell(`/?v=${ID}&q=ask1`, undefined, { expiresAt });
	const frame = await until(() => shell.document.querySelector('iframe'));
	expect(shell.app.calls).toEqual(expect.arrayContaining(['ready', 'expand', 'disableVerticalSwipes']));
	expect(shown(shell.document)).toEqual([]);

	const posted = answered(shell, frame);
	expect(posted.find(({ type }) => type === 'view-page')?.html).toContain('color-scheme: light;');
	shell.app.colorScheme = 'dark';
	shell.app.handlers.get('themeChanged')?.();
	expect(shell.document.documentElement.classList.contains('dark')).toBe(true);
	expect(posted.at(-1)).toMatchObject({ type: 'view-theme', css: expect.stringContaining('color-scheme: dark;') });

	setSystemTime(new Date(expiresAt - 1_000));
	shell.app.handlers.get('activated')?.();
	expect(shell.document.querySelector('.state')).toBeNull();
	setSystemTime(new Date(expiresAt));
	shell.app.handlers.get('activated')?.();
	setSystemTime();
	expect(shell.document.querySelector('.state')?.textContent).toBe(mergeLabels().viewExpired);
	expect(shell.document.querySelector('iframe')).toBeNull();
});

const hintOf = (document: Window['document']) => {
	const hint = document.querySelector('.hint');
	return hint && !hint.hasAttribute('hidden') ? hint.textContent : null;
};
const posts = (requests: string[]) => requests.filter((url) => url.startsWith('/api/answer'));
const labels = mergeLabels();

const shown = (document: Window['document']) => [...document.querySelectorAll('#actions button, #actions textarea')].filter((node) => !node.closest('[hidden]')).map((node) => node.textContent || node.getAttribute('placeholder'));
const button = (document: Window['document'], text: string) => until(() => [...(document.querySelector('#actions')?.querySelectorAll('button') ?? [])].find((node) => node.textContent === text && !node.closest('[hidden]')));

test('on a bound tab the view shows Choose and with changes for its option; an unbound tab and a view without q show neither', async () => {
	const bound = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING, diff: true });
	await button(bound.document, 'Choose Use mock');
	expect(shown(bound.document)).toEqual(['Choose Use mock', 'Use mock with changes']);
	expect(hintOf(bound.document)).toBeNull();

	const unbound = await openShell(`/?v=${ID}&q=ask1&t=Diff`, () => false, { binding: BINDING, diff: true });
	await until(() => unbound.document.querySelector('.diff'));
	await until(() => unbound.document.querySelector('.context'));
	expect(shown(unbound.document)).toEqual([]);
	expect(posts(unbound.requests)).toEqual([]);

	const plain = await openShell(`/?v=${ID}&t=Mock`, () => false, { binding: BINDING });
	await until(() => plain.document.querySelector('iframe'));
	expect(shown(plain.document)).toEqual([]);
	expect(hintOf(plain.document)).toBeNull();
});

test('a start parameter names the view, the tab and the question, and v in the address wins over it', async () => {
	for (const label of ['Entwürfe: größer 🧭', 'Mock']) {
		const published = { media: [], tabs: ['Notes', label].map((name) => ({ label: name, content: { markdown: name } })) };
		const binding = { ...BINDING, options: [{ index: 0, label: 'Keep notes', tab: 'Notes' }, { index: 1, label: 'Use mock', tab: label }] };
		const start = new URL(groupViewUrl('probe_bot', ID, 'ask1', label)).searchParams.get('startapp') ?? '';
		const shell = await openShell('/', () => false, { published, binding, initData: await launch({ start }) });
		(await button(shell.document, 'Choose Use mock')).click();
		await until(() => hintOf(shell.document) === labels.chosen);
		expect(shell.requests[0]).toBe(`/api/view?v=${ID}&q=ask1`);
	}
	const message = await openShell('/', () => false, { initData: await launch({ start: ID }) });
	await until(() => message.document.querySelector('#tabs'));
	expect(message.requests[0]).toBe(`/api/view?v=${ID}`);
	const addressed = await openShell(`/?v=${ID}`, () => false, { initData: await launch({ start: `${'B'.repeat(22)}-------ask1` }) });
	await until(() => addressed.document.querySelector('#tabs'));
	expect(addressed.requests[0]).toBe(`/api/view?v=${ID}`);
	const other = await openShell('/', () => false, { initData: await launch({ start: 'probe-0123456789abcdef-' }) });
	expect(other.document.getElementById('view')?.textContent).toBe(labels.viewOutside);
});

test('a tap on Choose posts the choice with the launch data and no comment, shows labels.chosen and closes', async () => {
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING });
	(await button(shell.document, 'Choose Use mock')).click();
	await until(() => hintOf(shell.document) === labels.chosen);
	await until(() => shell.app.calls.at(-1) === 'close');
	const [url] = posts(shell.requests);
	expect(url).toMatch(new RegExp(`^/api/answer\\?v=${ID}&q=ask1&n=1&c=[A-Za-z0-9_-]{22}&g=g1&t=[0-9a-f]{32}$`));
	const read = await shell.views.choices();
	expect(read).toMatchObject({ kind: 'ok', choices: [{ index: 1, ref: 'ask1', user: { id: USER } }] });
	const [choice] = read.kind === 'ok' ? read.choices : [];
	expect(choice).not.toHaveProperty('comment');
	expect(choice).not.toHaveProperty('desk');
	expect(shown(shell.document)).toEqual([]);
});

test('with changes takes a comment that Cancel drops and the submit stores trimmed, and the view closes', async () => {
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING });
	(await button(shell.document, 'Use mock with changes')).click();
	expect(shown(shell.document)).toEqual(['What should change?', 'Choose Use mock with changes', 'Cancel']);
	const draft = await until(() => shell.document.querySelector('textarea'));
	expect((await button(shell.document, 'Choose Use mock with changes')).disabled).toBe(true);
	draft.value = 'gone';
	draft.dispatchEvent(new shell.window.Event('input'));
	(await button(shell.document, 'Cancel')).click();
	expect(shown(shell.document)).toEqual(['Choose Use mock', 'Use mock with changes']);
	(await button(shell.document, 'Use mock with changes')).click();
	expect(draft.value).toBe('gone');
	draft.value = '  Darker header, no logo  ';
	draft.dispatchEvent(new shell.window.Event('input'));
	const form = await until(() => shell.document.querySelector('form'));
	form.requestSubmit(await button(shell.document, 'Choose Use mock with changes'));
	await until(() => shell.app.calls.at(-1) === 'close');
	expect(await shell.views.choices()).toMatchObject({ kind: 'ok', choices: [{ index: 1, ref: 'ask1', comment: 'Darker header, no logo' }] });
	expect(posts(shell.requests)).toHaveLength(1);
});

test('the view shows who chose above its buttons, as text alone, also when the question shows late', async () => {
	const picks = [{ by: 'Dana', label: 'Use mock' }, { by: '<img src=x>**Eli**', label: 'Keep notes', comment: '<b>Shorter</b>\n[list](https://example.com)' }];
	const lines = ['Dana: Use mock', '<img src=x>**Eli**: Keep notes with changes, “<b>Shorter</b>\n[list](https://example.com)”'];
	for (const hidden of [() => false, undefined]) {
		const shell = await openShell(`/?v=${ID}&q=ask1`, hidden, { binding: BINDING, picks });
		const section = await until(() => shell.document.querySelector('#picks'));
		expect([...section.children].map((line) => line.textContent)).toEqual(lines);
		expect(section.querySelectorAll('img, a')).toHaveLength(0);
	}
	const plain = await openShell(`/?v=${ID}&q=ask1`, () => false, { binding: BINDING });
	await button(plain.document, 'Choose Keep notes');
	expect(plain.document.querySelector('#picks')).toBeNull();
});

test('labels with {option} place the option name, and a label without it puts the name after it', async () => {
	const german = { choose: '{option} wählen', chooseChanged: '{option} mit Änderung', confirmChanged: 'Wähle', changePrompt: 'Was soll sich ändern?', cancel: 'Abbrechen' };
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING, labels: german });
	expect(await button(shell.document, 'Use mock wählen')).toBeTruthy();
	(await button(shell.document, 'Use mock mit Änderung')).click();
	expect(shown(shell.document)).toEqual(['Was soll sich ändern?', 'Wähle Use mock', 'Abbrechen']);
});

test.each([undefined, 'PNG bitte links'])('a Desk pick with comment %s is stored before the view closes and stays selected after reload', async (comment) => {
	const labels = ['Karten', 'Banner'];
	const binding = { desk: true, once: false, options: labels.map((tab, index) => ({ index: index + 8, label: `Nimm ${tab}`, tab })) };
	const published = { media: [], tabs: labels.map((label) => ({ label, content: { markdown: label }, role: 'option', ...(label === 'Karten' ? { recommended: true } : {}) })) };
	const open = (path: string) => openShell(path, () => false, { binding, published });
	const shell = await open(`/?v=${ID}&q=ask1`);
	const tab = await until(() => [...(shell.document.querySelector('#tabs')?.querySelectorAll('button') ?? [])].find((node) => node.textContent === 'B Banner'));
	await button(shell.document, 'Choose A');
	tab.click();
	if (comment) {
		(await button(shell.document, 'B with changes')).click();
		const draft = await until(() => shell.document.querySelector('textarea'));
		draft.value = comment;
		draft.dispatchEvent(new shell.window.Event('input'));
		const form = await until(() => shell.document.querySelector('form'));
		form.requestSubmit(await button(shell.document, 'Choose B with changes'));
	} else {
		(await button(shell.document, 'Choose B')).click();
	}
	await until(() => shell.app.calls.at(-1) === 'close');
	expect(await shell.views.choices()).toMatchObject({ kind: 'ok', choices: [{ index: 9, ref: 'ask1', desk: true, user: { id: USER }, ...(comment ? { comment } : {}) }] });
	const reloaded = await open(shell.window.location.pathname + shell.window.location.search);
	const chosen = await until(() => reloaded.document.querySelector('#tabs [aria-selected="true"]'));
	expect(chosen.textContent).toBe('B Banner');
	expect(chosen.getAttribute('aria-description')).toBe('Chosen');
});

test('a comparison of a question shows no buttons, and a question in a view without roles names the option', async () => {
	const tabs = [{ label: 'Now', role: 'comparison' }, { label: 'Wide', role: 'option', recommended: true }, { label: 'Slim', role: 'option' }].map((tab) => ({ ...tab, content: { markdown: tab.label } }));
	const binding = { once: false, options: [{ index: 0, label: 'Use wide', tab: 'Wide' }, { index: 1, label: 'Use slim', tab: 'Slim' }] };
	const shell = await openShell(`/?v=${ID}&q=ask1`, () => false, { binding, published: { media: [], tabs } });
	await button(shell.document, 'Choose A');
	const now = await until(() => [...(shell.document.querySelector('#tabs')?.querySelectorAll('button') ?? [])].find((node) => node.textContent === 'Now'));
	now.click();
	expect(shell.document.querySelector('#actions')?.hasAttribute('hidden')).toBe(true);

	const plain = tabs.map(({ label, content }) => ({ label: `A: ${label}`, content }));
	const old = await openShell(`/?v=${ID}&q=ask1`, () => false, { binding: { ...binding, options: binding.options.map((option) => ({ ...option, tab: `A: ${option.tab}` })) }, published: { media: [], tabs: plain } });
	(await until(() => old.document.querySelector('#tabs')?.querySelectorAll('button')[1])).click();
	expect(await button(old.document, 'Choose Use wide')).toBeTruthy();
});

const typed = async (shell: Awaited<ReturnType<typeof openShell>>, name: string, comment: string) => {
	(await button(shell.document, `${name} with changes`)).click();
	const field = await until(() => shell.document.querySelector('textarea'));
	field.value = comment;
	field.dispatchEvent(new shell.window.Event('input'));
	return field;
};
const submit = async (shell: Awaited<ReturnType<typeof openShell>>, name: string) => (await until(() => shell.document.querySelector('form'))).requestSubmit(await button(shell.document, `Choose ${name} with changes`));
const pill = (document: Window['document'], label: string) => until(() => [...(document.querySelector('#tabs')?.querySelectorAll('button') ?? [])].find((node) => node.textContent === label));
const visibleText = (document: Window['document']) => [...document.querySelectorAll('textarea')].filter((field) => !field.closest('[hidden]')).map((field) => [field.value, field.readOnly, field.disabled]);

test.each([429, 500, 503])('an answer without a reply (%p) says so, and Try again sends the same choice id with the comment still typed', async (status) => {
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING });
	await typed(shell, 'Use mock', 'Darker header');
	shell.answer(status);
	await submit(shell, 'Use mock');
	await until(() => hintOf(shell.document) === labels.viewUnsent + labels.viewRetry);
	expect(visibleText(shell.document)).toEqual([['Darker header', false, false]]);
	expect(shell.app.calls).not.toContain('close');
	shell.app.handlers.get('activated')?.();
	expect(posts(shell.requests)).toHaveLength(1);
	(await pill(shell.document, 'Notes')).click();
	expect(hintOf(shell.document)).toBeNull();
	(await pill(shell.document, 'Mock')).click();
	(await until(() => shell.document.querySelector('.hint')?.querySelector('button'))).click();
	await until(() => hintOf(shell.document) === labels.chosen);
	const [first, second] = posts(shell.requests);
	expect(second).toBe(first);
	expect(await shell.views.choices()).toMatchObject({ kind: 'ok', choices: [{ index: 1, comment: 'Darker header' }] });
});

test.each([[400, labels.viewChanged], [401, labels.viewExpired], [404, labels.viewGone], [410, labels.closed]])('after a refusal with %p a typed comment stays in sight below the reason, and nothing can be sent', async (status, reason) => {
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING });
	await typed(shell, 'Use mock', 'Darker header');
	shell.answer(status);
	await submit(shell, 'Use mock');
	await until(() => hintOf(shell.document) === reason);
	expect(visibleText(shell.document)).toEqual([['Darker header', true, false]]);
	expect(shown(shell.document)).toEqual(['What should change?']);
	expect(shell.document.querySelector('.hint')?.nextElementSibling?.id).toBe('actions');
	(await pill(shell.document, 'Notes')).click();
	expect([hintOf(shell.document), shown(shell.document)]).toEqual([reason, []]);
});

test('a tab opened before the view was replaced sends no answer for the new content, and an answer stored before counts once', async () => {
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING });
	const replace = () => shell.views.put({ view: { v: 1, tabs: [{ label: 'Notes', content: { markdown: 'new' } }, { label: 'Mock', content: { markdown: 'new' } }] }, media: [] }, { id: ID });
	await typed(shell, 'Use mock', 'Darker header');
	shell.lose();
	await submit(shell, 'Use mock');
	await until(() => hintOf(shell.document) === labels.viewUnsent + labels.viewRetry);
	expect(await replace()).toMatchObject({ kind: 'ok' });
	shell.document.querySelector('.hint')?.querySelector('button')?.click();
	await until(() => hintOf(shell.document) === labels.chosen);
	expect(await shell.views.choices()).toMatchObject({ kind: 'ok', choices: [{ index: 1, comment: 'Darker header' }] });

	const old = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING });
	await button(old.document, 'Choose Use mock');
	await old.views.put({ view: { v: 1, tabs: [{ label: 'Notes', content: { markdown: 'new' } }, { label: 'Mock', content: { markdown: 'new' } }] }, media: [] }, { id: ID });
	(await button(old.document, 'Choose Use mock')).click();
	await until(() => hintOf(old.document) === labels.viewChanged);
	expect(shown(old.document)).toEqual([]);
	expect(await old.views.choices()).toEqual({ kind: 'ok', choices: [] });
});

test.each([
	['its text', { markdown: 'Delete **it**?' }, BINDING],
	['its options', { markdown: 'Ship **it**?' }, { ...BINDING, options: [{ index: 0, label: 'Keep notes', tab: 'Notes' }, { index: 1, label: 'Drop mock', tab: 'Mock' }] }],
])('a tab that shows a question from before an edit of %s sends no answer, also when the question showed late', async (_part, body, choice) => {
	for (const hidden of [() => false, undefined]) {
		const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, hidden, { binding: BINDING });
		await button(shell.document, 'Choose Use mock');
		expect(await shell.views.context(ID, 'ask1', body, choice)).toMatchObject({ kind: 'ok' });
		(await button(shell.document, 'Choose Use mock')).click();
		await until(() => hintOf(shell.document) === labels.viewChanged);
		expect(shown(shell.document)).toEqual([]);
		expect(await shell.views.choices()).toEqual({ kind: 'ok', choices: [] });
	}
});

test('a question stored again with the pick of somebody else takes the answer of an open tab, also when the question showed late', async () => {
	for (const hidden of [() => false, undefined]) {
		const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, hidden, { binding: BINDING });
		await button(shell.document, 'Choose Use mock');
		expect(await shell.views.context(ID, 'ask1', { markdown: 'Ship **it**?' }, { ...BINDING, expiresAt: Date.now() + 60_000 }, [{ by: 'Eli', label: 'Keep notes' }])).toMatchObject({ kind: 'ok' });
		(await button(shell.document, 'Choose Use mock')).click();
		await until(() => hintOf(shell.document) !== null);
		expect(hintOf(shell.document)).toBe(labels.chosen);
		expect(await shell.views.choices()).toMatchObject({ kind: 'ok', choices: [{ index: 1 }] });
	}
});

test('launch data that grew older than 24 hours asks to open the view again and stores nothing', async () => {
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Notes`, () => false, { binding: BINDING });
	const keep = await button(shell.document, 'Choose Keep notes');
	setSystemTime(new Date(Date.now() + 86_402_000));
	keep.click();
	await until(() => hintOf(shell.document) === labels.viewExpired);
	setSystemTime();
	expect(shown(shell.document)).toEqual([]);
	expect([...shell.memory.entries.keys()].some((key) => key.startsWith('a:'))).toBe(false);
});

test('each option keeps its own comment when the tab changes, and an expired view shows every comment under its option', async () => {
	const expiresAt = Date.now() + 86_400_000;
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: BINDING, expiresAt });
	await typed(shell, 'Use mock', 'Darker header');
	(await pill(shell.document, 'Notes')).click();
	expect(visibleText(shell.document)).toEqual([]);
	await typed(shell, 'Keep notes', 'Shorter list');
	(await pill(shell.document, 'Mock')).click();
	expect(visibleText(shell.document)).toEqual([['Darker header', false, false]]);
	(await pill(shell.document, 'Notes')).click();
	expect(visibleText(shell.document)).toEqual([['Shorter list', false, false]]);
	setSystemTime(new Date(expiresAt));
	shell.app.handlers.get('activated')?.();
	setSystemTime();
	expect([...(shell.document.getElementById('view')?.children ?? [])].map((node) => node.className || node.id)).toEqual(['state', 'actions']);
	expect(shell.document.querySelector('.state')?.textContent).toBe(labels.viewExpired);
	expect([...shell.document.querySelectorAll('#actions p')].map((line) => line.textContent)).toEqual(['Keep notes with changes', 'Use mock with changes']);
	expect(visibleText(shell.document)).toEqual([['Shorter list', true, false], ['Darker header', true, false]]);
});

test('outside Telegram, which gives no launch data, the view says where it opens', async () => {
	const shell = await openShell(`/?v=${ID}`, undefined, { initData: '' });
	expect(shell.document.getElementById('view')?.textContent).toBe(labels.viewOutside);
	expect(shell.requests).toEqual([]);
});

test('an HTML question keeps its web, Telegram, mail and phone links as links with their address, and any other as text', async () => {
	const html = '<b>Ship</b> <a href="https://example.com/pr?a=1&amp;b=2">the <i>PR</i></a>, <a href="t.me/acme">chat</a>, <a href="mailto:dana@example.com">mail</a> or <a href="tg://user?id=1">Dana</a>?';
	const shell = await openShell(`/?v=${ID}&q=ask1`, () => false, { body: { html } });
	const context = await until(() => shell.document.querySelector('.context'));
	expect(context.textContent).toBe('Ship the PR, chat, mail or Dana?');
	const links = [...context.querySelectorAll('a')];
	expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['the PR', 'https://example.com/pr?a=1&b=2'], ['chat', 'https://t.me/acme'], ['mail', 'mailto:dana@example.com']]);
});

test('a binding that shows late brings the choice actions, and one still missing after 10 s shows labels.viewLate with Try again', async () => {
	const late = await openShell(`/?v=${ID}&q=ask1&t=Mock`, undefined, { binding: BINDING });
	await until(() => late.document.querySelector('.context'));
	await button(late.document, 'Choose Use mock');
	expect(hintOf(late.document)).toBeNull();

	let hidden = true;
	const missing = await openShell(`/?v=${ID}&q=ask1&t=Mock`, (key) => hidden && key === `c:${ID}:ask1`, { binding: BINDING });
	await until(() => missing.document.querySelector('iframe'));
	setSystemTime(new Date(Date.now() + 11_000));
	await until(() => hintOf(missing.document) === labels.viewLate + labels.viewRetry);
	expect(shown(missing.document)).toEqual([]);
	setSystemTime();
	hidden = false;
	missing.document.querySelector('.hint')?.querySelector('button')?.click();
	expect(hintOf(missing.document)).toBe(labels.viewLoading);
	await button(missing.document, 'Choose Use mock');
	expect([hintOf(missing.document), missing.document.querySelector('.context')?.textContent]).toEqual([null, 'Ship it?']);
});

test('a closed binding shows labels.closed and no choice actions', async () => {
	const shell = await openShell(`/?v=${ID}&q=ask1&t=Mock`, () => false, { binding: { ...BINDING, closed: true } });
	await until(() => hintOf(shell.document) === labels.closed);
	expect(shown(shell.document)).toEqual([]);
	expect(posts(shell.requests)).toEqual([]);
});

test('a question shows the viewer their own choice in place of Choose, once closed in place of both buttons, and the others below it, also when it shows late', async () => {
	const dana = { by: 'Dana', user: USER, label: 'Use mock', comment: 'Darker header' };
	const eli = { by: 'Eli', user: 112, label: 'Keep notes', comment: 'Shorter' };
	const nobody = { others: [] as string[], comment: [] as string[], list: [] as string[], chosen: [] as string[], buttons: [] as string[] };
	const texts = (document: Window['document'], selector: string) => [...document.querySelectorAll(selector)].filter((node) => !node.closest('[hidden]')).map((node) => node.textContent);
	const lines = ['Dana: Use mock with changes, “Darker header”', 'Eli: Keep notes with changes, “Shorter”'];
	for (const hidden of [() => false, undefined]) {
		for (const [picks, closed, seen] of [
			[[dana, eli], true, { own: ['Your vote: Use mock with changes'], hint: null, ...nobody, comment: ['“Darker header”'], others: lines.slice(1), chosen: ['Mock'] }],
			[[{ user: USER, label: 'Keep notes' }], true, { own: ['Your vote: Keep notes'], hint: null, ...nobody, chosen: ['Notes'] }],
			[[{ ...dana, user: 113 }, eli], true, { own: [], hint: labels.closed, ...nobody, list: lines }],
			[[{ user: 113, label: 'Keep notes' }], true, { own: [], hint: labels.closed, ...nobody }],
			[[dana, eli], false, { own: ['Your vote: Use mock'], hint: null, ...nobody, comment: ['“Darker header”'], list: lines.slice(1), chosen: ['Mock'], buttons: ['Use mock with changes'] }],
			[[{ user: USER, label: 'Keep notes' }], false, { own: ['Your vote: Keep notes'], hint: null, ...nobody, chosen: ['Notes'], buttons: ['Keep notes with changes'] }],
			[[{ ...dana, user: 113 }, eli], false, { own: [], hint: null, ...nobody, list: lines, buttons: ['Choose Use mock', 'Use mock with changes'] }],
		] as const) {
			const { document } = await openShell(`/?v=${ID}&q=ask1&t=Mock`, hidden, { binding: { ...BINDING, closed }, picks });
			await until(() => document.querySelector('.context') && document.querySelector('#actions'));
			const chosen = [...document.querySelectorAll('#tabs [aria-description="Chosen"]')].map((node) => node.textContent);
			expect({ own: texts(document, '.own'), hint: hintOf(document), comment: texts(document, '.comment'), others: texts(document, '.others p'), list: texts(document, '#picks p'), chosen, buttons: shown(document) }).toEqual(structuredClone(seen) as never);
		}
	}
});
