import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { type Browser, type BrowserContext, type BrowserContextOptions, chromium, type Frame, type Page, type Route, webkit } from 'playwright-core';
import { groupViewUrl } from '../core/render.ts';
import type { ChoiceBinding, ShownPick, StoredContent, StoredView } from '../core/types.ts';
import { BOT, ID, launchKey, MEDIA, MEDIA_KEY, memoryStorage, ORIGIN, UPLOAD_KEY, USER } from './fixtures.ts';
import { PAGE_BRIDGE, PAGE_BRIDGE_HASH, PAGE_LINKS, PAGE_LINKS_HASH } from './bridge.ts';
import { viewClient } from './client.ts';
import { createViewHandler } from './handler.ts';
import { test } from './shard.browser.ts';
import { STORED } from './shell.ts';

setDefaultTimeout(30_000);

const { hex, launch } = await launchKey();
const CLIP = `data:video/mp4;base64,${readFileSync(new URL('./testdata/clip.mp4', import.meta.url)).toString('base64')}`;
const DEVICES = {
	desktop: { viewport: { width: 1100, height: 720 } },
	phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
} satisfies Record<string, BrowserContextOptions>;
type Device = keyof typeof DEVICES;
type Tab = StoredView['tabs'][number];
type Size = { width: number; height: number };
type Options = { device?: Device; viewport?: Size; colorScheme?: 'light' | 'dark'; reducedMotion?: 'reduce'; wanted?: string; answer?: unknown; holdImages?: Promise<void>; media?: { type: string; bytes: Uint8Array<ArrayBuffer> }[]; question?: string; choice?: ChoiceBinding; picks?: ShownPick[]; late?: boolean; query?: [string, string][]; permissions?: string[]; clock?: 'runs' | 'stands'; delayMessages?: number; start?: string; group?: { tab?: string; user?: number }; serve?: (url: URL, route: Route) => Promise<boolean> };

const page = (html: string): StoredContent => ({ page: html });
const scripted = (html: string): Tab[] => [{ label: 'A', content: { page: html, script: true } }];
const ELSEWHERE = 'https://elsewhere.example';
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const REMOTE: Record<string, { contentType: string; body: string | Buffer }> = {
	'/dot.png': { contentType: 'image/png', body: DOT },
	'/style.css': { contentType: 'text/css', body: 'h1 { color: rgb(1, 2, 3); }' },
	'/lib.js': { contentType: 'text/javascript', body: "document.documentElement.dataset.remote = 'ran';" },
	'/data': { contentType: 'text/plain', body: 'got' },
};
const options = (...labels: string[]): Tab[] => labels.map((label, index) => ({ label, content: page('<h1>Mock</h1>'), role: 'option', ...(index === 0 ? { recommended: true } : {}) }));
const STYLE = '<style>html, body { margin: 0; } p, a, button, div { display: block; width: 100%; height: 40px; margin: 0; padding: 0; border: 0; }</style>';
const stacked = (heights: number[]): Tab[] =>
	heights.map((height, i) => ({
		label: 'ABC'[i] ?? '',
		content: page(
			`${STYLE}<h1 style="margin: 0; height: 60px">${'ABC'[i]}</h1><a id="link" href="javascript:void(0)">Link</a><button id="button">Knopf</button><div id="pointer" style="cursor: pointer">Zeiger</div><p id="plain">Text</p><div id="spin" role="spinbutton">5</div><div id="quiet" tabindex="-1">Fokus</div><div id="host" role="button" tabindex="0"><template shadowrootmode="open"><span id="inner" style="display: block; height: 40px">Schatten</span></template></div><div style="height: ${height}px"></div>`,
		),
	}));
const contained = (html: (inner: string) => string): Tab[] => [3000, 1500].map((height, i) => ({ label: 'AB'[i] ?? '', content: page(html(`<h1 style="margin: 0">${'AB'[i]}</h1><div style="height: ${height}px"></div>`)) }));
const FULL_HEIGHT = (inner: string) => `<style>html, body { margin: 0; height: 100%; overflow: hidden; }</style><main id="main" style="height: 100%; overflow: auto">${inner}</main>`;

const telegramStub = (initData: string, colorScheme: 'light' | 'dark' = 'light') => `
window.opened = [];
window.headerColors = [];
window.closes = 0;
window.tgHandlers = {};
sessionStorage.setItem('__telegram__initParams', JSON.stringify({ tgWebAppData: ${JSON.stringify(initData)} }));
window.Telegram = { WebApp: {
	initData: ${JSON.stringify(initData)}, colorScheme: ${JSON.stringify(colorScheme)},
	ready() {}, expand() {}, disableVerticalSwipes() {}, close() { closes++; },
	isVersionAtLeast() { return true; }, setHeaderColor(color) { if (/^#[0-9a-f]{6}$|^rgb\\(\\d+, \\d+, \\d+\\)$/i.test(color)) headerColors.push(Object.assign(new Option().style, { color }).color); },
	openLink(url) { opened.push(url); }, openTelegramLink(url) { opened.push(url); },
	onEvent(name, handler) { tgHandlers[name] = handler; },
	BackButton: { shown: false, taps: new Set(), show() { this.shown = true; }, hide() { this.shown = false; }, onClick(tap) { this.taps.add(tap); }, offClick(tap) { this.taps.delete(tap); } },
} };`;

beforeAll(async () => {
	for (const [name, text, hash] of [['PAGE_BRIDGE_HASH', PAGE_BRIDGE, PAGE_BRIDGE_HASH], ['PAGE_LINKS_HASH', PAGE_LINKS, PAGE_LINKS_HASH]] as const) {
		const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('base64');
		if (hash !== `sha256-${digest}`) throw new Error(`the browser would block the script of ${name}, which must be sha256-${digest}`);
	}
});

for (const engine of [chromium, webkit])
	describe(engine.name(), () => {
		let browser: Browser;
		let context: BrowserContext | undefined;
		beforeAll(async () => {
			browser = await engine.launch();
		}, 60_000);
		afterEach(async () => {
			await context?.unrouteAll({ behavior: 'ignoreErrors' });
			await context?.close();
			context = undefined;
		}, 30_000);
		afterAll(async () => {
			await browser?.close();
		}, 60_000);

		async function open(tabs: Tab[], opts: Options = {}) {
			const memory = memoryStorage();
			const handle = createViewHandler({ storage: memory.storage, botId: BOT, allowedUsers: [USER], uploadKey: UPLOAD_KEY, mediaKey: MEDIA_KEY, publicKey: hex });
			const expiresAt = Date.now() + 86_400_000;
			const upload = (target: string, body: string | Uint8Array<ArrayBuffer>, type = 'application/json') =>
				handle(new Request(`${ORIGIN}${target}`, { method: 'PUT', headers: { Authorization: `Bearer ${UPLOAD_KEY}`, 'Content-Type': type }, body }));
			const media = opts.media ?? [];
			for (const [index, { type, bytes }] of media.entries()) expect((await upload(`/api/media/${ID}/g1/${index}?e=${expiresAt}`, bytes, type)).status).toBe(200);
			const stored = { generation: 'g1', expiresAt, media: media.map(({ type, bytes }) => ({ type, size: bytes.byteLength })), view: { v: 1, tabs } };
			expect((await upload(`/api/view/${ID}`, JSON.stringify(stored))).status).toBe(200);
			const ask = async () => {
				const body = { markdown: opts.question };
				expect((await upload(`/api/view/${ID}/context/ask1`, JSON.stringify(opts.choice ? { body, choice: opts.choice, ...(opts.picks ? { picks: opts.picks } : {}) } : body))).status).toBe(200);
			};
			if (opts.question !== undefined && !opts.late) await ask();
			context = await browser.newContext({ ...DEVICES[opts.device ?? 'desktop'], ...(opts.viewport ? { viewport: opts.viewport } : {}), ...(opts.reducedMotion ? { reducedMotion: opts.reducedMotion } : {}), ...(opts.permissions ? { permissions: opts.permissions } : {}) });
			context.setDefaultNavigationTimeout(20_000);
			context.setDefaultTimeout(5000);
			if (opts.clock) await context.clock.install();
			if (opts.clock === 'stands') await context.clock.pauseAt(Date.now() + 1_000);
			if (opts.delayMessages)
				await context.addInitScript((delay) => {
					if (window.parent !== window) return;
					window.addEventListener('message', (event) => {
						if (!event.isTrusted || event.source === window) return;
						event.stopImmediatePropagation();
						setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: event.data, source: event.source })), delay);
					});
				}, opts.delayMessages);
			const startParam = opts.group && (new URL(groupViewUrl('probe_bot', ID, opts.question !== undefined ? 'ask1' : undefined, opts.group.tab)).searchParams.get('startapp') ?? '');
			const initData = await launch({ ...(startParam !== undefined ? { start: startParam } : {}), ...(opts.group?.user !== undefined ? { userId: opts.group.user } : {}) });
			const requests: string[] = [];
			await context.route('**/*', async (route) => {
				const request = route.request();
				const url = new URL(request.url());
				requests.push(url.href);
				if (url.href === 'https://telegram.org/js/telegram-web-app.js') return route.fulfill({ contentType: 'text/javascript', body: telegramStub(initData, opts.colorScheme) });
				if (url.href === 'https://telegram.org/probe.js') return route.fulfill({ contentType: 'text/javascript', body: "document.documentElement.dataset.probe = 'ran';" });
				const remote = url.origin === ELSEWHERE ? REMOTE[url.pathname] : undefined;
				if (remote) return route.fulfill({ ...remote, headers: { 'access-control-allow-origin': '*' } });
				if (url.protocol === 'blob:') return route.continue();
				if (url.origin !== ORIGIN) return route.abort();
				if (await opts.serve?.(url, route)) return;
				if (opts.answer !== undefined && url.pathname === '/api/view') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(opts.answer) });
				if (opts.holdImages && url.pathname.startsWith('/m/') && !(await request.headerValue('range'))) await opts.holdImages;
				const sent = request.method() === 'GET' || request.method() === 'HEAD' ? null : request.postDataBuffer();
				const body = sent ? new Uint8Array(sent) : undefined;
				const response = await handle(new Request(url, { method: request.method(), headers: await request.allHeaders(), ...(body ? { body } : {}) }));
				return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
			});
			const tab = await context.newPage();
			tab.on('websocket', (socket) => requests.push(socket.url()));
			const search = new URLSearchParams(startParam !== undefined ? { tgWebAppStartParam: startParam } : { v: ID, ...(opts.wanted ? { t: opts.wanted } : {}), ...(opts.question !== undefined ? { q: 'ask1' } : {}) });
			for (const [name, value] of opts.query ?? []) search.append(name, value);
			await tab.goto(`${ORIGIN}/?${search}#tgWebAppData=${encodeURIComponent(initData)}`, { waitUntil: 'domcontentloaded' });
			await tab.locator(opts.start ?? '#panels').first().waitFor({ timeout: 20_000 });
			return { page: tab, requests, ask, views: viewClient({ origin: ORIGIN, uploadKey: UPLOAD_KEY, fetch: handle }), answers: () => [...memory.entries.keys()].filter((key) => key.startsWith('a:')) };
		}

		const opened = (tab: Page): Promise<string[]> => tab.evaluate(() => Reflect.get(window, 'opened'));
		const noticeOf = (tab: Page) => tab.locator('.notice').evaluate((node: HTMLElement) => (node.hidden ? null : node.textContent));
		async function retry(check: () => Promise<void>) {
			for (const end = Date.now() + 4000; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
				try {
					return await check();
				} catch (error) {
					if (Date.now() > end) throw error;
				}
			}
		}
		const frameSelector = (index: number) => `#panels > section:nth-child(${index + 1}) iframe`;
		const position = (tab: Page) => tab.locator('#panels').evaluate((strip: HTMLElement) => Math.round(strip.scrollLeft / strip.clientWidth));
		async function preview(tab: Page, index?: number): Promise<Frame> {
			const handle = await tab.locator(frameSelector(index ?? (await position(tab)))).elementHandle();
			const frame = await handle?.contentFrame();
			if (!frame) throw new Error('page frame missing');
			await frame.waitForSelector('h1', { state: 'attached' });
			return frame;
		}
		async function drain(tab: Page) {
			await tab.evaluate(
				() =>
					new Promise<void>((resolve) => {
						const done = (event: MessageEvent) => {
							if (event.source !== window || event.data !== 'test-barrier') return;
							window.removeEventListener('message', done);
							resolve();
						};
						window.addEventListener('message', done);
						window.postMessage('test-barrier', '*');
					}),
			);
		}
		async function selected(tab: Page, label: string) {
			await tab.waitForFunction((label) => {
				const tabs = [...document.querySelectorAll('#tabs [role="tab"]')];
				const index = tabs.findIndex((button) => button.textContent === label);
				const strip = document.getElementById('panels');
				return index >= 0 && strip !== null && tabs.every((button, i) => button.getAttribute('aria-selected') === String(i === index)) && Math.abs(strip.scrollLeft - index * strip.clientWidth) < 2;
			}, label);
		}
		async function settled(tab: Page, label: string) {
			await selected(tab, label);
			await tab.locator('#panels').evaluate(
				(strip: HTMLElement) =>
					new Promise<void>((resolve) => {
						let last = strip.scrollLeft;
						let since = Date.now();
						const check = () => {
							if (strip.scrollLeft !== last) [last, since] = [strip.scrollLeft, Date.now()];
							if (Date.now() - since >= 400) resolve();
							else setTimeout(check, 30);
						};
						check();
					}),
			);
			await selected(tab, label);
		}
		const trackPages = (tab: Page) =>
			tab.locator('#panels').evaluate((strip: HTMLElement) => {
				const seen: number[] = [];
				Reflect.set(window, 'seen', seen);
				strip.addEventListener('scroll', () => seen.push(Math.round((strip.scrollLeft / strip.clientWidth) * 100) / 100));
			});
		async function passed(tab: Page) {
			const trace = await tab.waitForFunction(() => {
				const seen: unknown = Reflect.get(window, 'seen');
				const strip = document.getElementById('panels');
				return Array.isArray(seen) && strip !== null && seen.at(-1) === Math.round((strip.scrollLeft / strip.clientWidth) * 100) / 100 && seen;
			});
			return ((await trace.jsonValue()) as number[]).filter((value, i, all) => value !== all[i - 1]);
		}
		async function tapPage(tab: Page, x: number, id: string, touch: boolean) {
			const frame = await tab.locator(frameSelector(await position(tab))).boundingBox();
			const target = await (await preview(tab)).locator(`#${id}`).boundingBox();
			if (!frame || !target) throw new Error('page missing');
			const point = { x: frame.x + frame.width * x, y: target.y + target.height / 2 };
			if (touch) await tab.touchscreen.tap(point.x, point.y);
			else await tab.mouse.click(point.x, point.y);
			await drain(tab);
		}
		const place = (tab: Page, index: number, id?: string) => preview(tab, index).then((frame) => frame.evaluate((id) => Math.round((id ? document.getElementById(id) : document.scrollingElement)?.scrollTop ?? -1), id));
		async function scrollIn(tab: Page, index: number, top: number, id?: string) {
			await (await preview(tab, index)).evaluate(
				([top, id]) =>
					new Promise((resolve) => {
						const scroller = id ? document.getElementById(id) : document.scrollingElement;
						scroller?.scrollTo(0, top);
						setTimeout(resolve, 100);
					}),
				[top, id] as const,
			);
			await drain(tab);
		}
		const MOCKS: ChoiceBinding = { once: false, options: ['Cards', 'Banner', 'Links'].map((label, index) => ({ index, label, tab: label })) };

		test('a view opened from a group shows its question, opens the tab of the choice already made and takes another choice', async () => {
			const { page: tab, views } = await open(options('Cards', 'Banner', 'Links'), { device: 'phone', question: 'Which mock?', choice: MOCKS, group: { tab: 'Banner' } });
			await selected(tab, 'B Banner');
			expect(await tab.locator('#question').textContent()).toBe('Which mock?');
			await tab.locator('#tabs [role="tab"]').nth(2).click();
			await tab.getByRole('button', { name: 'C with changes' }).click();
			await tab.locator('#actions textarea').fill('Larger icons');
			await tab.getByRole('button', { name: 'Choose C with changes' }).click();
			await tab.locator('.hint', { hasText: 'Sent.' }).waitFor();
			expect(await views.choices()).toMatchObject({ kind: 'ok', choices: [{ view: ID, ref: 'ask1', index: 2, comment: 'Larger icons', user: { id: USER } }] });
		});

		test('a view opened from a group after the decision shows who chose and takes no choice, and long votes leave room for the page', async () => {
			const picks = [{ by: 'Dana', label: 'Banner' }, ...Array.from({ length: 12 }, (_, index) => ({ by: `Person ${index}`, label: 'Cards', comment: 'Larger icons. '.repeat(20) }))];
			const { page: tab } = await open(options('Cards', 'Banner', 'Links'), { device: 'phone', question: 'Which mock?', choice: { ...MOCKS, closed: true }, picks, group: { tab: 'Banner' } });
			await selected(tab, 'B Banner');
			expect(await tab.locator('#picks p').first().textContent()).toBe('Dana: Banner');
			expect(await tab.getByRole('button', { name: 'Choose B' }).count()).toBe(0);
			const [list, stage] = [await tab.locator('#picks').boundingBox(), await tab.locator('#stage').boundingBox()];
			expect(list?.height).toBeLessThanOrEqual(844 * 0.3 + 12);
			expect(stage?.height).toBeGreaterThan(300);
		});

		test('a view opened from a group opens on the recommended tab before a choice, and shows nothing to a user who is not allowed', async () => {
			const { page: tab } = await open(options('Cards', 'Banner', 'Links'), { device: 'phone', question: 'Which mock?', choice: MOCKS, group: {} });
			await selected(tab, 'A Cards');
			await context?.close();
			const refused = await open(options('Cards', 'Banner', 'Links'), { device: 'phone', question: 'Which mock?', choice: MOCKS, group: { user: 999 }, start: '.state' });
			expect(await refused.page.locator('#view').textContent()).toBe('This view expired. Open it again from the chat.');
			expect(refused.answers()).toEqual([]);
		});

		test.each([
			['phone', true],
			['desktop', false],
		] as const)('on a %s a tap in the outer quarter of the page jumps to the next tab at once, wrapping', async (device, touch) => {
			const { page: tab } = await open(stacked([2000, 2000, 2000]), { device });
			await preview(tab, 0);
			await trackPages(tab);
			for (const label of ['B', 'C', 'A']) {
				await tapPage(tab, 0.9, 'plain', touch);
				await selected(tab, label);
			}
			await tapPage(tab, 0.1, 'plain', touch);
			await settled(tab, 'C');
			expect(await passed(tab)).toEqual([1, 2, 0, 2]);
		});

		test('a tap in the middle of the page, on a link, a button, a pointer cursor, a spin button, tabindex -1 or a shadow tree keeps the tab', async () => {
			const { page: tab } = await open(stacked([2000, 2000, 2000]), { device: 'phone' });
			await preview(tab, 0);
			await tapPage(tab, 0.5, 'plain', true);
			await settled(tab, 'A');
			for (const id of ['link', 'button', 'pointer', 'spin', 'quiet', 'inner']) {
				await tapPage(tab, 0.9, id, true);
				await settled(tab, 'A');
			}
		});

		test('a drag back to its start and a click that clears a selection keep the tab, and the same click then jumps', async () => {
			const { page: tab } = await open(stacked([2000, 2000, 2000]));
			const frame = await tab.locator(frameSelector(0)).boundingBox();
			const plain = await (await preview(tab, 0)).locator('#plain').boundingBox();
			if (!frame || !plain) throw new Error('page missing');
			const [x, y] = [frame.x + frame.width * 0.9, plain.y + plain.height / 2];
			await tab.mouse.move(x, y);
			await tab.mouse.down();
			await tab.mouse.move(x - 80, y, { steps: 5 });
			await tab.mouse.move(x, y, { steps: 5 });
			await tab.mouse.up();
			await drain(tab);
			await settled(tab, 'A');
			await (await preview(tab, 0)).evaluate(() => getSelection()?.selectAllChildren(document.querySelector('h1') ?? document.body));
			await tab.mouse.click(x, y);
			await drain(tab);
			await settled(tab, 'A');
			await tab.mouse.click(x, y);
			await selected(tab, 'B');
		});

		test('a pill, a key and a tap jump to their tab without passing the tabs between', async () => {
			const tabs: Tab[] = ['A', 'B', 'C', 'D'].map((label) => ({ label, content: page(`${STYLE}<h1>${label}</h1><p id="plain">Text</p>`) }));
			const { page: tab } = await open(tabs);
			await preview(tab, 0);
			await trackPages(tab);
			await tab.getByRole('tab', { name: 'D', exact: true }).click();
			await settled(tab, 'D');
			await tab.keyboard.press('ArrowRight');
			await settled(tab, 'A');
			await tab.keyboard.press('ArrowLeft');
			await settled(tab, 'D');
			await tapPage(tab, 0.9, 'plain', false);
			await settled(tab, 'A');
			expect(await passed(tab)).toEqual([3, 0, 3, 0]);
		});

		test('every page follows the pixels of the shown page, a shorter one up to its end, and a hidden page moves none', async () => {
			const { page: tab } = await open(stacked([3000, 1500, 6000]), { device: 'phone' });
			await preview(tab, 0);
			await scrollIn(tab, 0, 700);
			expect([await place(tab, 1), await place(tab, 2)]).toEqual([700, 700]);
			await scrollIn(tab, 0, 2400);
			await tab.getByRole('tab', { name: 'B', exact: true }).click();
			await settled(tab, 'B');
			expect(await place(tab, 1)).toBeLessThan(1500);
			await tab.getByRole('tab', { name: 'C', exact: true }).click();
			await settled(tab, 'C');
			expect([await place(tab, 0), await place(tab, 2)]).toEqual([2400, 2400]);
			await scrollIn(tab, 0, 500);
			expect(await place(tab, 2)).toBe(2400);
		});

		const PICTURE = `data:image/png;base64,${DOT.toString('base64')}`;
		const pictures = (label: string, heights: number[], between = ''): Tab => ({
			label,
			content: page(`<style>body { margin: 0; } h1, h2 { margin: 0 0 8px; } img { display: block; width: 100%; } * + img { margin-top: 24px; }</style><h1>${label}</h1>${heights.map((height, index) => `${index > 0 ? between : ''}<img src="${PICTURE}" style="height: ${height}px">`).join('')}`),
		});
		const tops = async (tab: Page, index: number) => (await preview(tab, index)).evaluate(() => [...document.images].map((image) => Math.round(image.getBoundingClientRect().top)));
		const bottom = async (tab: Page, index: number) => (await preview(tab, index)).evaluate(() => document.documentElement.scrollHeight);

		test.each([
			['alone', ''],
			['with a heading above each', '<h2>State</h2>'],
		])('pictures %s start at the same height in every page with as many, whatever their own height, and any other page keeps its layout', async (_, between) => {
			const { page: tab } = await open([pictures('A', [244, 244, 244, 844, 844], between), pictures('B', [244, 387, 244, 1905, 900], between), pictures('C', [300, 100], between), pictures('D', [300, 100, 700], between)], { device: 'phone' });
			await preview(tab, 0);
			await retry(async () => expect(await tops(tab, 0)).toEqual(await tops(tab, 1)));
			const [first = 0, second = 0, third = 0, fourth = 0, fifth = 0] = await tops(tab, 0);
			const gap = second - first - 244;
			expect([third - second, fourth - third, fifth - fourth]).toEqual([387 + gap, 244 + gap, 1905 + gap]);
			expect(await bottom(tab, 0)).toBe(await bottom(tab, 1));
			expect((await tops(tab, 2))[1]).toBe(first + 300 + gap);
			for (const top of [600, 2500, 5000]) {
				await scrollIn(tab, 0, top);
				await tab.getByRole('tab', { name: 'B', exact: true }).click();
				await settled(tab, 'B');
				expect(await tops(tab, 1)).toEqual(await tops(tab, 0));
				await tab.getByRole('tab', { name: 'A', exact: true }).click();
				await settled(tab, 'A');
			}
		});

		test('a page with a script neither changes the grid of the others nor follows it, whatever it reports', async () => {
			const loud = pictures('B', [244, 900]);
			const html = 'page' in loud.content ? loud.content.page : '';
			const { page: tab } = await open([pictures('A', [244, 244]), { label: 'B', content: { page: `${html}<script>parent.postMessage({ type: 'view-rows', rows: [5000, 5000, 5000] }, '*');</script>`, script: true } }, pictures('C', [300, 244])], { device: 'phone' });
			await preview(tab, 0);
			await retry(async () => expect(await tops(tab, 0)).toEqual(await tops(tab, 2)));
			const [first = 0, second = 0] = await tops(tab, 0);
			expect([first < 100, second - first]).toEqual([true, 324]);
			const [own = 0, next = 0] = await tops(tab, 1);
			expect(next - own).toBe(268);
		});

		test('a turned phone gets a new grid', async () => {
			const scaled = (label: string, shapes: number[]): Tab => ({ label, content: page(`<style>body { margin: 0; } img { display: block; width: 100%; margin-bottom: 24px; }</style><h1 hidden>${label}</h1>${shapes.map((shape) => `<img src="${PICTURE}" style="aspect-ratio: 1 / ${shape}">`).join('')}`) });
			const { page: tab } = await open([scaled('A', [1, 1, 1, 1, 1]), scaled('B', [1, 2, 1, 1, 1])], { device: 'phone' });
			await preview(tab, 0);
			await retry(async () => expect(await tops(tab, 0)).toEqual(await tops(tab, 1)));
			await tab.setViewportSize({ width: 844, height: 390 });
			await retry(async () => expect((await tops(tab, 0))[2]).toBeGreaterThan(2000));
			await tab.getByRole('tab', { name: 'B', exact: true }).click();
			await settled(tab, 'B');
			await retry(async () => expect(await tops(tab, 1)).toEqual(await tops(tab, 0)));
		});

		test('a page whose main scroll area is a full-height container keeps its place across tabs', async () => {
			const { page: tab } = await open(contained(FULL_HEIGHT), { device: 'phone' });
			await preview(tab, 0);
			await scrollIn(tab, 0, 740, 'main');
			await tab.getByRole('tab', { name: 'B', exact: true }).click();
			await settled(tab, 'B');
			expect(await place(tab, 1, 'main')).toBe(740);
		});

		test.each([
			['hidden', 'visibility: hidden'],
			['nearly off-screen', 'transform: translateX(99%)'],
		])('a %s full-screen drawer does not take the place of the visible main scroll area', async (_, style) => {
			const drawer = (inner: string) =>
				`<style>html, body { margin: 0; height: 100%; overflow: hidden; }</style><header style="height: 48px">Kopf</header><main id="main" style="height: calc(100% - 48px); overflow: auto">${inner}</main><aside style="position: fixed; inset: 0; overflow: auto; ${style}"><div style="height: 5000px"></div></aside>`;
			const { page: tab } = await open(contained(drawer), { device: 'phone' });
			await preview(tab, 0);
			await scrollIn(tab, 0, 740, 'main');
			await tab.getByRole('tab', { name: 'B', exact: true }).click();
			await settled(tab, 'B');
			expect(await place(tab, 1, 'main')).toBe(740);
		});

		test('left and right move from the shell and from a page, wrapping, and stay in a text field', async () => {
			const tabs: Tab[] = ['A', 'B', 'C'].map((label) => ({ label, content: page(`<h1 tabindex="0">${label}</h1><input id="field" value="abcd">`) }));
			const { page: tab } = await open(tabs);
			await preview(tab, 0);
			await tab.keyboard.press('ArrowLeft');
			await selected(tab, 'C');
			await (await preview(tab, 2)).locator('h1').click();
			await tab.keyboard.press('ArrowRight');
			await selected(tab, 'A');
			await (await preview(tab, 0)).locator('#field').click();
			await tab.keyboard.press('ArrowRight');
			await drain(tab);
			await settled(tab, 'A');
		});

		test('left and right at either end of an email or a number field keep the tab, and inside the field they move the caret', async () => {
			const tabs: Tab[] = ['A', 'B', 'C'].map((label) => ({ label, content: page(`<h1>${label}</h1><input id="mail" type="email" value="ab@c.de"><input id="count" type="number" value="1234">`) }));
			const { page: tab } = await open(tabs);
			await tab.getByRole('tab', { name: 'B', exact: true }).click();
			await settled(tab, 'B');
			const frame = await preview(tab, 1);
			for (const field of ['#mail', '#count'])
				for (const key of ['ArrowLeft', 'ArrowRight']) {
					await frame.locator(field).click();
					for (let press = 0; press < 9; press++) await tab.keyboard.press(key);
					await drain(tab);
					await settled(tab, 'B');
				}
			await frame.locator('#mail').click();
			for (let press = 0; press < 9; press++) await tab.keyboard.press('ArrowLeft');
			await tab.keyboard.press('ArrowRight');
			await tab.keyboard.type('X');
			expect(await frame.locator('#mail').inputValue()).toBe('aXb@c.de');
			await frame.locator('#count').click();
			for (let press = 0; press < 9; press++) await tab.keyboard.press('ArrowLeft');
			await tab.keyboard.press('ArrowRight');
			await tab.keyboard.type('9');
			expect(await frame.locator('#count').inputValue()).toBe('19234');
		});

		test('a wheel right after an arrow in a field changes the tab, again on the same page, after a pick of another page and on a Markdown tab', async () => {
			const tabs: Tab[] = [
				...['A', 'B', 'C'].map((label) => ({ label, content: page(`<h1>${label}</h1><input id="mail" type="email" value="ab@c.de">`) })),
				{ label: 'Notes', content: { markdown: '# Notes' } },
			];
			const { page: tab } = await open(tabs);
			await tab.evaluate(() => {
				const frozen = performance.now();
				Object.defineProperty(performance, 'now', { value: () => frozen, configurable: true });
			});
			const box = await tab.locator('#panels').boundingBox();
			if (!box) throw new Error('strip missing');
			const pill = (label: string) => tab.getByRole('tab', { name: label, exact: true });
			const painted = () => tab.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
			const picked = (label: string) => async () => {
				await pill(label).click();
				await selected(tab, label);
			};
			const armed = async (index: number, between: () => Promise<void>, dx: number) => {
				await (await preview(tab, index)).locator('#mail').click();
				await tab.keyboard.press('ArrowRight');
				await between();
				await painted();
				await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
				await tab.mouse.wheel(dx * box.width * 0.6, 0);
			};
			await armed(0, async () => {}, 1);
			await settled(tab, 'B');
			await pill('A').click();
			await settled(tab, 'A');
			await armed(0, async () => {}, 1);
			await settled(tab, 'B');
			await pill('A').click();
			await settled(tab, 'A');
			await armed(0, picked('B'), 1);
			await settled(tab, 'C');
			await armed(2, picked('Notes'), -1);
			await settled(tab, 'C');
		});

		test('a wheel after an arrow in a field changes the tab when its scroll comes before the messages of the page', async () => {
			const { page: tab } = await open(['A', 'B'].map((label) => ({ label, content: page(`<h1>${label}</h1><input id="mail" type="email" value="ab@c.de">`) })), { delayMessages: 60 });
			const frame = await preview(tab, 0);
			await tab.evaluate(() => {
				const frozen = performance.now();
				Object.defineProperty(performance, 'now', { value: () => frozen, configurable: true });
			});
			await frame.locator('#mail').click();
			await tab.keyboard.press('ArrowRight');
			await tab.waitForTimeout(200);
			const box = await tab.locator('#panels').boundingBox();
			if (!box) throw new Error('strip missing');
			await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
			await tab.mouse.wheel(box.width * 0.6, 0);
			await settled(tab, 'B');
		});

		const LONG = `Which **one**? ${'The page keeps the swipe and the keys while the question is open. '.repeat(6)}`;
		const folded = (tab: Page) =>
			tab.evaluate(() => {
				const fold = document.querySelector('#question .fold');
				const button = document.getElementById('ask');
				return {
					expanded: button?.getAttribute('aria-expanded'),
					button: button ? getComputedStyle(button).display !== 'none' : null,
					height: fold ? Math.round(fold.getBoundingClientRect().height - parseFloat(getComputedStyle(fold).paddingTop)) : null,
				};
			});
		const CLOSED = { expanded: 'false', button: true, height: 44 };
		const settle = (tab: Page) => tab.waitForFunction(() => document.querySelector('#question .fold')?.getAnimations().length === 0);
		const frameHeight = (tab: Page) => tab.locator(frameSelector(0)).evaluate((frame: HTMLElement) => frame.getBoundingClientRect().height);

		test('a question shows two lines above the pill row, flowing under the chevron, slides open on a tap and pushes the page down by its height, and a second tap closes it', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: LONG });
			await preview(tab, 0);
			expect(await tab.locator('#view > *').evaluateAll((nodes) => nodes.map((node) => node.id || node.className))).toEqual(['question', 'tabs', 'stage', 'hint']);
			expect(await folded(tab)).toEqual(CLOSED);
			expect(
				await tab.evaluate(() => {
					const button = document.getElementById('ask')?.getBoundingClientRect();
					const walker = document.createTreeWalker(document.querySelector('#question .context') as Node, NodeFilter.SHOW_TEXT);
					const lines: DOMRect[] = [];
					for (let node = walker.nextNode(); node; node = walker.nextNode()) {
						const range = document.createRange();
						range.selectNodeContents(node);
						lines.push(...[...range.getClientRects()].filter((rect) => rect.width > 0));
					}
					if (!button) return null;
					const beside = lines.filter((rect) => rect.top < button.bottom - 4);
					return { first: beside.length > 0 && beside.every((rect) => rect.right <= button.left), under: lines.some((rect) => rect.top >= button.bottom - 4 && rect.right > button.left) };
				}),
			).toEqual({ first: true, under: true });
			const inside = () =>
				tab.evaluate(() => {
					const fold = (document.querySelector('#question .fold') as HTMLElement).getBoundingClientRect();
					const button = (document.getElementById('ask') as HTMLElement).getBoundingClientRect();
					return button.top >= fold.top && button.bottom <= fold.bottom && button.right <= fold.right;
				});
			expect(await inside()).toBe(true);
			const page = await frameHeight(tab);
			const boxHeight = () => tab.locator('#question').evaluate((node: HTMLElement) => node.getBoundingClientRect().height);
			const shut = await boxHeight();
			await tab.locator('#ask').tap();
			await settle(tab);
			const opened = await folded(tab);
			expect(opened).toMatchObject({ expanded: 'true', button: true });
			expect(opened.height ?? 0).toBeGreaterThan(44 * 2);
			expect(await tab.locator('#question').textContent()).toBe(LONG.replace(/\*\*/g, ''));
			expect(Math.round(page - (await frameHeight(tab)))).toBe(Math.round((await boxHeight()) - shut));
			expect(await inside()).toBe(true);
			await tab.locator('#ask').tap();
			await settle(tab);
			expect(await folded(tab)).toEqual(CLOSED);
			expect(await frameHeight(tab)).toBe(page);
		});

		const tapAt = async (tab: Page, selector: string, dx: number, dy: number) => {
			const box = await tab.locator(selector).boundingBox();
			if (!box) throw new Error(`${selector} missing`);
			await tab.touchscreen.tap(box.x + dx, box.y + dy);
		};

		test('a tap on the folded text opens the question, Escape closes it, and while it is open a pill and a key still change the tab', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: LONG });
			await preview(tab, 0);
			await tapAt(tab, '#question .fold', 20, 30);
			await settle(tab);
			expect(await folded(tab)).toMatchObject({ expanded: 'true' });
			await tab.getByRole('tab', { name: 'B', exact: true }).tap();
			await settled(tab, 'B');
			await tab.keyboard.press('ArrowLeft');
			await settled(tab, 'A');
			expect(await folded(tab)).toMatchObject({ expanded: 'true' });
			await tab.keyboard.press('Escape');
			await settle(tab);
			expect(await folded(tab)).toEqual(CLOSED);
		});

		test('the question slides with a height transition, and with reduced motion it opens and closes at once', async () => {
			const run = (tab: Page) =>
				tab.evaluate(() => {
					const fold = document.querySelector('#question .fold') as HTMLElement;
					(document.getElementById('ask') as HTMLElement).click();
					return fold.getAnimations().map((animation) => (animation as CSSTransition).transitionProperty);
				});
			const moving = await open(stacked([2000, 2000]), { question: LONG });
			await moving.page.locator('#ask').waitFor();
			expect(await run(moving.page)).toContain('height');
			await context?.close();
			const still = await open(stacked([2000, 2000]), { question: LONG, reducedMotion: 'reduce' });
			await still.page.locator('#ask').waitFor();
			expect(await run(still.page)).toEqual([]);
			expect((await folded(still.page)).height ?? 0).toBeGreaterThan(44);
			expect(await run(still.page)).toEqual([]);
			expect(await folded(still.page)).toEqual(CLOSED);
		});

		test('a tap on a link of the folded question opens the link alone, Enter on it opens the question, and Tab skips it and a hidden code block', async () => {
			const code = `\n\n\`\`\`\n${'x'.repeat(300)}\n\`\`\``;
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: `See [the docs](https://example.com/docs). ${LONG}${code}` });
			await preview(tab, 0);
			await tab.locator('#ask').focus();
			await tab.keyboard.press('Tab');
			expect(await tab.evaluate(() => ({ inside: document.activeElement?.closest('#question .context') ?? null, top: document.querySelector('#question .fold')?.scrollTop }))).toEqual({ inside: null, top: 0 });
			const link = await tab.locator('#question .link').boundingBox();
			if (!link) throw new Error('link missing');
			await tab.touchscreen.tap(link.x + link.width / 2, link.y + link.height / 2);
			expect(await tab.evaluate(() => Reflect.get(window, 'opened'))).toEqual(['https://example.com/docs']);
			expect(await folded(tab)).toMatchObject({ expanded: 'false' });
			await tab.locator('#question .link').focus();
			await tab.keyboard.press('Enter');
			await settle(tab);
			expect(await tab.evaluate(() => Reflect.get(window, 'opened'))).toEqual(['https://example.com/docs']);
			expect(await folded(tab)).toMatchObject({ expanded: 'true' });
		});

		test('the folded text stays in the accessibility tree of chromium, and Escape from a link of the open question puts focus on the chevron', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { question: `See [the docs](https://example.com/docs). ${LONG}` });
			await preview(tab, 0);
			if (engine === chromium) {
				const { nodes } = await (await tab.context().newCDPSession(tab)).send('Accessibility.getFullAXTree');
				expect(nodes.some((node) => String(node.name?.value ?? '').includes('The page keeps the swipe'))).toBe(true);
			}
			await tab.locator('#ask').click();
			await settle(tab);
			await tab.locator('#question .link').focus();
			await tab.keyboard.press('Escape');
			expect(await tab.evaluate(() => document.activeElement?.id)).toBe('ask');
		});

		test('Escape pressed in a page closes the question', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { question: LONG });
			const frame = await preview(tab, 0);
			await tab.locator('#ask').click();
			await settle(tab);
			await frame.locator('#button').click();
			await tab.keyboard.press('Escape');
			await tab.waitForFunction(() => document.getElementById('ask')?.getAttribute('aria-expanded') === 'false');
			await settle(tab);
			expect(await folded(tab)).toEqual(CLOSED);
		});

		test('while it closes the question shows all its text unmasked, and the folded fade comes once it is closed', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { question: LONG });
			await tab.locator('#ask').click();
			await settle(tab);
			const mask = () =>
				tab.evaluate(() => {
					const style = getComputedStyle(document.querySelector('#question .context') as Element);
					return style.maskImage || style.webkitMaskImage;
				});
			expect(
				await tab.evaluate(() => {
					(document.getElementById('ask') as HTMLElement).click();
					const style = getComputedStyle(document.querySelector('#question .context') as Element);
					return style.maskImage || style.webkitMaskImage;
				}),
			).toBe('none');
			await settle(tab);
			expect(await mask()).not.toBe('none');
		});

		test('a slide reversed halfway keeps the text unmasked until the panel is shut, and ends open or folded as last asked', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { question: LONG });
			await tab.locator('#ask').waitFor();
			const masked = await tab.evaluate(async () => {
				const fold = document.querySelector('#question .fold') as HTMLElement;
				const button = document.getElementById('ask') as HTMLElement;
				button.click();
				await new Promise((resolve) => setTimeout(resolve, 60));
				button.click();
				const wrong: number[] = [];
				const end = performance.now() + 350;
				while (performance.now() < end) {
					const style = getComputedStyle(fold);
					const text = getComputedStyle(fold.querySelector('.context') as Element);
					const height = fold.getBoundingClientRect().height - parseFloat(style.paddingTop);
					if ((text.maskImage || text.webkitMaskImage) !== 'none' && height > 45) wrong.push(height);
					await new Promise((resolve) => requestAnimationFrame(resolve));
				}
				return wrong;
			});
			expect(masked).toEqual([]);
			await settle(tab);
			expect(await folded(tab)).toEqual(CLOSED);
			await tab.locator('#ask').click();
			await settle(tab);
			const full = (await folded(tab)).height ?? 0;
			await tab.evaluate(async () => {
				const button = document.getElementById('ask') as HTMLElement;
				button.click();
				await new Promise((resolve) => setTimeout(resolve, 60));
				button.click();
			});
			await settle(tab);
			expect(await folded(tab)).toEqual({ expanded: 'true', button: true, height: full });
		});

		test('the chevron stays in sight while a long open question scrolls, and a wide code line scrolls sideways', async () => {
			const code = `\n\n\`\`\`\n${'x'.repeat(300)}\n\`\`\``;
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: `${LONG.repeat(4)}${code}` });
			await tab.locator('#ask').tap();
			await settle(tab);
			const sight = await tab.evaluate(() => {
				const fold = document.querySelector('#question .fold') as HTMLElement;
				fold.scrollTop = fold.scrollHeight;
				const port = fold.getBoundingClientRect();
				const button = (document.getElementById('ask') as HTMLElement).getBoundingClientRect();
				const pre = fold.querySelector('pre') as HTMLElement;
				pre.scrollLeft = 100;
				return { scrolled: fold.scrollTop > 0, inside: button.top >= port.top - 1 && button.bottom <= port.bottom + 1, sideways: pre.scrollLeft };
			});
			expect(sight).toEqual({ scrolled: true, inside: true, sideways: 100 });
		});

		test('a resize measures the question again: three lines at 390 px show whole at 1100 px, fold again at 390 px, and show whole once closed after a resize while open', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: 'Which one? '.repeat(9) });
			await preview(tab, 0);
			expect(await folded(tab)).toEqual(CLOSED);
			await tab.setViewportSize({ width: 1100, height: 844 });
			await tab.waitForFunction(() => getComputedStyle(document.getElementById('ask') as Element).display === 'none');
			expect(await folded(tab)).toEqual({ expanded: 'false', button: false, height: 22 });
			await tab.setViewportSize({ width: 390, height: 844 });
			await tab.waitForFunction(() => getComputedStyle(document.getElementById('ask') as Element).display !== 'none');
			expect(await folded(tab)).toEqual(CLOSED);
			await tab.locator('#ask').tap();
			await settle(tab);
			await tab.setViewportSize({ width: 1100, height: 844 });
			await tab.locator('#ask').tap();
			await settle(tab);
			expect(await folded(tab)).toEqual({ expanded: 'false', button: false, height: 22 });
		});

		test('a selection in the folded text keeps it folded, and an open question fits its text after a resize', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: `${LONG}\n\n### Heading\n\n${LONG}` });
			await preview(tab, 0);
			expect(
				await tab.evaluate(() => {
					const first = document.querySelector('#question .context p') as Node;
					getSelection()?.selectAllChildren(first);
					(document.querySelector('#question .fold') as HTMLElement).click();
					return document.getElementById('ask')?.getAttribute('aria-expanded');
				}),
			).toBe('false');
			await tab.evaluate(() => getSelection()?.removeAllRanges());
			await tab.locator('#ask').tap();
			await settle(tab);
			await tab.setViewportSize({ width: 844, height: 844 });
			await tab.waitForFunction(() => {
				const fold = document.querySelector('#question .fold') as HTMLElement;
				const text = fold.querySelector('.context') as HTMLElement;
				return Math.abs(fold.getBoundingClientRect().bottom - text.getBoundingClientRect().bottom) < 1;
			});
		});

		test('a focused link of a whole question hands focus to the chevron once a resize folds it', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { question: `${'Which one? '.repeat(9)}See [the docs](https://example.com/docs).` });
			await preview(tab, 0);
			expect(await folded(tab)).toMatchObject({ button: false });
			await tab.locator('#question .link').focus();
			await tab.setViewportSize({ width: 390, height: 844 });
			await tab.waitForFunction(() => document.activeElement?.id === 'ask');
		});

		test('the view keeps its content inside the safe area and the content safe area that Telegram reports', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: LONG });
			await preview(tab, 0);
			const edges = await tab.evaluate(() => {
				const root = document.documentElement.style;
				[['safe-area-inset-top', 59], ['content-safe-area-inset-top', 46], ['safe-area-inset-bottom', 34]].forEach(([name, px]) => root.setProperty(`--tg-${name}`, `${px}px`));
				const top = (document.getElementById('question') as HTMLElement).getBoundingClientRect().top;
				const bottom = (document.getElementById('stage') as HTMLElement).getBoundingClientRect().bottom;
				return { top: Math.round(top), gap: Math.round(innerHeight - bottom) };
			});
			expect(edges).toEqual({ top: 59 + 46 + 12, gap: 34 });
		});

		test('in a landscape phone view with Telegram insets an open long question leaves the page in sight, and a late side inset folds it again', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: LONG.repeat(3) });
			await tab.setViewportSize({ width: 844, height: 390 });
			await preview(tab, 0);
			await tab.evaluate(() => document.documentElement.style.setProperty('--tg-safe-area-inset-top', '70px'));
			await tab.locator('#ask').click();
			await settle(tab);
			expect(await frameHeight(tab)).toBeGreaterThan(40);
			await tab.locator('#ask').click();
			await settle(tab);
			await context?.close();
			const { page: wide } = await open(stacked([2000, 2000]), { question: 'Which one? '.repeat(12) });
			await preview(wide, 0);
			expect(await folded(wide)).toMatchObject({ button: false });
			await wide.evaluate(() => ['left', 'right'].forEach((side) => document.documentElement.style.setProperty(`--tg-safe-area-inset-${side}`, '300px')));
			await wide.waitForFunction(() => getComputedStyle(document.getElementById('ask') as Element).display !== 'none');
		});

		test('a link in the question opens through Telegram and leaves the question open', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { question: `${LONG} See [the docs](https://example.com/docs).` });
			await tab.locator('#ask').click();
			await settle(tab);
			await tab.locator('#question .link').click();
			expect(await tab.evaluate(() => Reflect.get(window, 'opened'))).toEqual(['https://example.com/docs']);
			expect(await folded(tab)).toMatchObject({ expanded: 'true' });
		});

		test('a question of two lines shows whole without a button, in a view of one tab too, and a view without a question shows none', async () => {
			const one = await open(stacked([2000]).slice(0, 1), { question: 'Which one?' });
			await preview(one.page, 0);
			expect(await one.page.locator('#view > *').evaluateAll((nodes) => nodes.map((node) => node.id || node.className))).toEqual(['question', 'stage', 'hint']);
			expect(await folded(one.page)).toEqual({ expanded: 'false', button: false, height: 22 });
			expect(await one.page.locator('#question').textContent()).toBe('Which one?');
			await context?.close();
			const none = await open(stacked([2000, 2000]));
			await preview(none.page, 0);
			expect(await none.page.locator('#question').count()).toBe(0);
			expect(await none.page.locator('#tabs [role="tab"]').count()).toBe(2);
		});

		test('a question that shows late appears above the pill row, takes its height from the page once, and opens and closes', async () => {
			const { page: tab, ask } = await open(stacked([2000, 2000]), { question: LONG, late: true });
			await preview(tab, 0);
			const height = await frameHeight(tab);
			await ask();
			await tab.locator('#ask').waitFor({ timeout: 15_000 });
			expect(await folded(tab)).toEqual(CLOSED);
			const box = await tab.locator('#question').evaluate((node: HTMLElement) => node.getBoundingClientRect().height + parseFloat(getComputedStyle(node).marginTop));
			expect(Math.round(height - (await frameHeight(tab)))).toBe(Math.round(box));
			await tab.locator('#ask').click();
			await settle(tab);
			expect(await folded(tab)).toMatchObject({ expanded: 'true' });
			await tab.keyboard.press('Escape');
			await settle(tab);
			expect(await folded(tab)).toEqual(CLOSED);
		});

		test('with the question present a full-height container keeps its place across tabs', async () => {
			const { page: tab } = await open(contained(FULL_HEIGHT), { device: 'phone', question: LONG });
			await preview(tab, 0);
			await scrollIn(tab, 0, 740, 'main');
			await tab.getByRole('tab', { name: 'B', exact: true }).click();
			await settled(tab, 'B');
			expect(await place(tab, 1, 'main')).toBe(740);
		});

		const titled = (): Tab[] => ['A: Kompakt', 'B: Weit', 'C'].map((label) => ({ label, content: page(`<h1>${label}</h1>`) }));

		test('a pill spaces its tag like a chip avatar and its title like a chip label', async () => {
			const tabs: Tab[] = [...options('Kompakt'), { label: 'Weit', content: page('<h1>Weit</h1>'), role: 'comparison' }];
			const { page: view } = await open(tabs, { device: 'phone' });
			const spacing = (name: string) => view.getByRole('tab', { name, exact: true }).evaluate((pill) => {
				const box = pill.getBoundingClientRect();
				const tag = pill.querySelector('b')?.getBoundingClientRect();
				const title = pill.querySelector('span');
				const range = document.createRange();
				if (title) range.selectNodeContents(title);
				const text = title ? range.getBoundingClientRect() : undefined;
				return {
					tagStart: tag && Math.round(tag.left - box.left),
					tagTop: tag && Math.round(tag.top - box.top),
					tagEnd: tag && !text ? Math.round(box.right - tag.right) : undefined,
					between: tag && text ? Math.round(text.left - tag.right) : undefined,
					textStart: !tag && text ? Math.round(text.left - box.left) : undefined,
					textEnd: text && Math.round(box.right - text.right),
				};
			});
			expect(await spacing('A Kompakt')).toEqual({ tagStart: 8, tagTop: 8, tagEnd: undefined, between: 8, textStart: undefined, textEnd: 16 });
			expect(await spacing('Weit')).toEqual({ tagStart: undefined, tagTop: undefined, tagEnd: undefined, between: undefined, textStart: 16, textEnd: 16 });
		});

		test('view answer buttons have round ends and no line above them', async () => {
			const { page: view } = await open(stacked([120, 120]), {
				device: 'phone',
				question: 'Welche Variante?',
				choice: { once: false, options: [{ index: 0, label: 'A', tab: 'A' }, { index: 1, label: 'B', tab: 'B' }] },
			});
			for (const label of ['Choose A', 'A with changes']) {
				const button = view.getByRole('button', { name: label, exact: true });
				await button.waitFor();
				const rounded = await button.evaluate((node) => {
					const corners = getComputedStyle(node);
					const radius = node.getBoundingClientRect().height / 2;
					return [corners.borderTopLeftRadius, corners.borderTopRightRadius, corners.borderBottomRightRadius, corners.borderBottomLeftRadius]
						.every((corner) => parseFloat(corner) >= radius);
				});
				expect(rounded).toBe(true);
			}
			expect(await view.locator('footer').evaluate((bar) => getComputedStyle(bar).borderTopWidth)).toBe('0px');
		});

		test.each([
			['light', 'rgb(27, 143, 205)', 'rgb(50, 152, 61)', 'rgb(241, 241, 246)'],
			['dark', 'rgb(59, 110, 193)', 'rgb(49, 158, 49)', 'rgb(54, 46, 57)'],
		] as const)('Desk controls match Telegram button colors and white labels in %s', async (colorScheme, primary, success, neutral) => {
			const { page: view } = await open(options('Karten', 'Banner'), {
				device: 'phone', colorScheme, question: 'Welche Variante?', query: [['r', ''], ['c', 'B: Banner']],
				choice: { desk: true, once: false, options: [{ index: 0, label: 'A: Karten', tab: 'Karten' }, { index: 1, label: 'B: Banner', tab: 'Banner' }] },
			});
			const fill = (control: ReturnType<Page['getByRole']>) => control.evaluate((node) => getComputedStyle(node).backgroundColor);
			expect(await fill(view.getByRole('tab', { name: 'A Karten' }).locator('b'))).toBe(primary);
			expect(await fill(view.getByRole('tab', { name: 'B Banner' }))).toBe(success);
			expect(await fill(view.getByRole('button', { name: 'Choose B', exact: true }))).toBe(success);
			expect(await fill(view.getByRole('button', { name: 'B with changes', exact: true }))).toBe(neutral);
			const ink = (control: ReturnType<Page['getByRole']>) => control.evaluate((node) => getComputedStyle(node).color);
			expect(await ink(view.getByRole('tab', { name: 'A Karten' }).locator('b'))).toBe('rgb(255, 255, 255)');
			expect(await ink(view.getByRole('tab', { name: 'B Banner' }))).toBe('rgb(255, 255, 255)');
			expect(await ink(view.getByRole('button', { name: 'Choose B', exact: true }))).toBe('rgb(255, 255, 255)');
		});

		test('wrapping from the last tab restores the first tab’s launch inset', async () => {
			const tabs: Tab[] = [...options('Eine Zeile', 'Zwei Zeilen', 'PNG-Knopf'), { label: 'Heute: Umschalter oben', content: page('<h1>Mock</h1>'), role: 'comparison' }];
			const { page: tab } = await open(tabs, { device: 'phone' });
			const row = tab.locator('#tabs');
			const firstInset = () => row.evaluate((nav) => nav.querySelector('[role=tab]')!.getBoundingClientRect().left - nav.getBoundingClientRect().left);
			await selected(tab, 'A Eine Zeile');
			const launchInset = await firstInset();
			expect(launchInset).toBeGreaterThan(0);
			for (const label of ['B Zwei Zeilen', 'C PNG-Knopf', 'Heute: Umschalter oben']) {
				await tab.keyboard.press('ArrowRight');
				await selected(tab, label);
			}
			expect(await row.evaluate((nav) => nav.scrollLeft)).toBeGreaterThan(0);
			await tab.keyboard.press('ArrowRight');
			await selected(tab, 'A Eine Zeile');
			expect(await firstInset()).toBeCloseTo(launchInset, 1);
		});

		test('the open tab is filled, the recommended badge is blue and the choice stays checked', async () => {
			const { page: tab } = await open(options('Cards', 'Banner', 'Links'), { device: 'phone', question: 'Which mock?', query: [['r', ''], ['c', 'B: Banner']] });
			const states = () => tab.getByRole('tab').evaluateAll((buttons) => buttons.map((button) => {
				const paint = getComputedStyle(button);
				const check = getComputedStyle(button, '::after');
				return {
					text: button.textContent,
					fill: paint.backgroundColor !== 'rgba(0, 0, 0, 0)',
					border: parseFloat(paint.borderTopWidth) > 0,
					blue: getComputedStyle(button.querySelector('b')!).backgroundColor === 'rgb(27, 143, 205)',
					check: check.borderLeftStyle === 'solid' && parseFloat(check.borderLeftWidth) > 0,
				};
			}));
			await selected(tab, 'B Banner');
			expect(await states()).toEqual([
				{ text: 'A Cards', fill: false, border: false, blue: true, check: false },
				{ text: 'B Banner', fill: true, border: false, blue: false, check: true },
				{ text: 'C Links', fill: false, border: false, blue: false, check: false },
			]);
			await tab.getByRole('tab', { name: 'C Links' }).click();
			await selected(tab, 'C Links');
			expect(await states()).toEqual([
				{ text: 'A Cards', fill: false, border: false, blue: true, check: false },
				{ text: 'B Banner', fill: false, border: false, blue: false, check: true },
				{ text: 'C Links', fill: true, border: false, blue: false, check: false },
			]);
		});

		test.each([
			['its tag', [['c', 'B']], 'B: Weit'],
			['its full label', [['c', 'B: Weit']], 'B: Weit'],
			['a tag without a title', [['c', 'C']], 'C'],
			['t before c', [['t', 'A: Kompakt'], ['c', 'B']], 'A: Kompakt'],
		] as const)('an old desk button opens the tab of %s', async (_, query, label) => {
			const { page: tab, requests } = await open(titled(), { query: query.map(([name, value]) => [name, value]) });
			await selected(tab, label);
			expect(await tab.locator('#question').count()).toBe(0);
			expect(requests.filter((url) => url.includes('/api/view?')).every((url) => !url.includes('q='))).toBe(true);
		});

		test('an old desk question shows behind the button with its http links, and the host is asked for no question', async () => {
			const question = 'Which one?\nA: Fast\n  B: Thorough\n\nSee the docs and this.';
			const start = question.indexOf('the docs');
			const links: [string, string][] = [
				['l', `${start},${start + 8},https://example.com/docs`],
				['l', `${start + 2},${start + 5},https://example.com/overlap`],
				['l', `${question.indexOf('this')},${question.indexOf('this') + 4},javascript:alert(1)`],
			];
			const { page: tab, requests } = await open(titled(), { query: [['q', question], ...links, ['c', 'B']] });
			await selected(tab, 'B: Weit');
			await tab.locator('#ask').click();
			expect(await tab.locator('#question p').evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).innerText))).toEqual(['Which one?\nA: Fast\n  B: Thorough', 'See the docs and this.']);
			expect(await tab.locator('#question .link').allTextContents()).toEqual(['the docs']);
			await tab.locator('#question .link').click();
			expect(await tab.evaluate(() => Reflect.get(window, 'opened'))).toEqual(['https://example.com/docs']);
			expect(requests.filter((url) => url.includes('/api/view?')).every((url) => !url.includes('q='))).toBe(true);
		});

		test.each([
			['no ref', [['q', 'Ok?']], 'Ok?'],
			['a ref with a link', [['q', 'Docs'], ['l', '0,4,https://example.com/docs']], 'Docs'],
		] as const)('a q that is %s is an old question, and a ref alone asks the host', async (_, query, text) => {
			const old = await open(titled(), { query: query.map(([name, value]) => [name, value]) });
			expect(await old.page.locator('#question').textContent()).toBe(text);
			expect(old.requests.some((url) => url.includes('/api/view?') && url.includes('q='))).toBe(false);
			await context?.close();
			const current = await open(titled(), { question: 'From the host' });
			expect(await current.page.locator('#question').textContent()).toBe('From the host');
			expect(current.requests.some((url) => url.includes('/api/view?') && url.includes('q=ask1'))).toBe(true);
		});

		test('in a view of pages and a Markdown tab, keys pass the Markdown tab and the pages keep their place', async () => {
			const tall = (label: string) => page(`<h1>${label}</h1><div style="height: 3000px"></div>`);
			const tabs: Tab[] = [
				{ label: 'A', content: tall('A') },
				{ label: 'Notes', content: { markdown: `# Notes\n\n${'Zeile\n\n'.repeat(200)}` } },
				{ label: 'B', content: tall('B') },
			];
			const { page: tab } = await open(tabs, { device: 'phone' });
			await preview(tab, 0);
			await preview(tab, 2);
			await scrollIn(tab, 0, 500);
			await tab.keyboard.press('ArrowRight');
			await selected(tab, 'Notes');
			expect(await tab.locator('#panels > section:nth-child(2)').evaluate((panel) => panel.scrollTop)).toBe(0);
			await tab.keyboard.press('ArrowRight');
			await settled(tab, 'B');
			expect(await place(tab, 2)).toBe(500);
		});

		test('a page frame that loads late takes the place before its images load, and a page too short for it takes it after', async () => {
			const tabs: Tab[] = [
				{ label: 'A', content: page('<h1>A</h1><div style="height: 3000px"></div>') },
				{ label: 'B', content: page('<h1>B</h1><img src="media:0" width="1" height="1"><div style="height: 3000px"></div>') },
				{ label: 'C', content: page('<h1>C</h1><img src="media:0" style="width: 3000px">') },
			];
			const [probe, images] = [Promise.withResolvers<false>(), Promise.withResolvers<void>()];
			const { page: tab } = await open(tabs, {
				device: 'phone',
				delayMessages: 60,
				holdImages: images.promise,
				media: [{ type: 'image/png', bytes: Uint8Array.from(DOT) }],
				serve: async (url, route) => url.pathname.startsWith('/m/') && (await route.request().headerValue('range')) !== null && probe.promise,
			});
			await preview(tab, 0);
			expect(await tab.locator(frameSelector(1)).count()).toBe(0);
			await scrollIn(tab, 0, 500);
			probe.resolve(false);
			await tab.locator(frameSelector(1)).waitFor({ state: 'attached', timeout: 10_000 });
			await retry(async () => expect(await place(tab, 1)).toBe(500));
			expect(await (await preview(tab, 1)).evaluate(() => document.images[0]?.complete)).toBe(false);
			expect(await place(tab, 2)).toBe(0);
			images.resolve();
			await retry(async () => expect(await place(tab, 2)).toBe(500));
		});

		test('a scroll of the shown page while its images still load leads the others and stays when the page loads', async () => {
			const tabs: Tab[] = [
				{ label: 'A', content: page('<h1>A</h1><img src="media:0" width="1" height="1"><div style="height: 3000px"></div>') },
				{ label: 'B', content: page('<h1>B</h1><div style="height: 1500px"></div>') },
			];
			const images = Promise.withResolvers<void>();
			const { page: tab } = await open(tabs, { device: 'phone', holdImages: images.promise, media: [{ type: 'image/png', bytes: MEDIA.png }] });
			const shown = await preview(tab, 0);
			await scrollIn(tab, 0, 500);
			expect(await place(tab, 1)).toBe(500);
			expect(await shown.evaluate(() => document.images[0]?.complete)).toBe(false);
			images.resolve();
			await shown.waitForFunction(() => document.images[0]?.complete, undefined, { polling: 100, timeout: 10_000 });
			await drain(tab);
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(await place(tab, 0)).toBe(500);
		});

		const darken = (tab: Page) =>
			tab.evaluate(() => {
				Reflect.set(Reflect.get(window, 'Telegram').WebApp, 'colorScheme', 'dark');
				Reflect.get(window, 'tgHandlers').themeChanged();
			});

		test.each([false, true])('a theme change recolours a page and keeps its typed text and its place, with script %p', async (script) => {
			const { page: tab } = await open(['A', 'B'].map((label) => ({ label, content: { page: `<h1>${label}</h1><input id="field"><div style="height: 3000px"></div>`, ...(script ? { script } : {}) } })), { device: 'phone' });
			const frame = await preview(tab, 0);
			await frame.locator('#field').fill('half a sentence');
			await scrollIn(tab, 0, 500);
			await darken(tab);
			for (const index of [0, 1]) await (await preview(tab, index)).waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === 'dark', undefined, { polling: 100 });
			expect(await frame.locator('#field').inputValue()).toBe('half a sentence');
			expect([await place(tab, 0), await place(tab, 1)]).toEqual([500, 500]);
		});

		test('a theme change leaves a raw page as its file has it', async () => {
			const { page: tab } = await open([{ label: 'A', content: { page: '<style>body { background: rgb(9, 9, 9); }</style><h1>A</h1><input id="field">', raw: true } }]);
			const frame = await preview(tab, 0);
			await frame.locator('#field').fill('kept');
			await darken(tab);
			await drain(tab);
			expect(await frame.evaluate(() => [getComputedStyle(document.documentElement).colorScheme, getComputedStyle(document.body).backgroundColor])).toEqual(['normal', 'rgb(9, 9, 9)']);
			expect(await frame.locator('#field').inputValue()).toBe('kept');
		});

		test('Telegram gets the page color for its header at the start and after every theme change', async () => {
			const { page: tab } = await open(stacked([3000]), { device: 'phone' });
			const theme = (colorScheme: string, background: string) =>
				tab.evaluate(([scheme, color]) => {
					document.documentElement.style.setProperty('--tg-theme-bg-color', color ?? '');
					Reflect.set(Reflect.get(window, 'Telegram').WebApp, 'colorScheme', scheme);
					Reflect.get(window, 'tgHandlers').themeChanged();
				}, [colorScheme, background]);
			await theme('light', '#fcf8f0');
			await theme('dark', '#121a24');
			expect(await tab.evaluate(() => Reflect.get(window, 'headerColors'))).toEqual(['rgb(255, 255, 255)', 'rgb(252, 248, 240)', 'rgb(18, 26, 36)']);
		});

		test('a page plays a data: video', async () => {
			const { page: tab } = await open([{ label: 'A', content: page(`<h1>A</h1><video id="clip" muted playsinline src="${CLIP}"></video>`) }]);
			const played = await (await preview(tab, 0)).evaluate(async () => {
				const video = document.getElementById('clip') as HTMLVideoElement;
				await video.play();
				await new Promise((resolve) => setTimeout(resolve, 400));
				return video.currentTime;
			});
			expect(played).toBeGreaterThan(0);
		});

		const clips = (scope: Frame | Page, selector: string) =>
			scope.evaluate((selector) => [...document.querySelectorAll<HTMLVideoElement>(selector)].map((video) => (!video.paused ? 'runs' : (video.dataset.target ?? String(video.currentTime)) === '0' ? 'stands at the start' : 'stands midway')), selector);
		const halfway = (scope: Frame | Page, selector: string) =>
			scope.locator(selector).evaluate(async (video: HTMLVideoElement) => {
				await new Promise((resolve) => {
					video.addEventListener('seeked', resolve, { once: true });
					video.currentTime = 1;
				});
				video.dataset.target = '1';
				video.addEventListener('seeking', () => (video.dataset.target = String(video.currentTime)));
			});

		test('the videos of a page go back to the beginning when its tab hides, and the running ones start again when it shows', async () => {
			const films = page(`<h1>Films</h1><video autoplay muted loop playsinline src="${CLIP}"></video><video id="byhand" muted loop playsinline src="${CLIP}"></video><video id="sought" muted playsinline src="${CLIP}"></video>`);
			const { page: tab } = await open([{ label: 'Before', content: films }, { label: 'After', content: films }]);
			const [before, after] = [await preview(tab, 0), await preview(tab, 1)];
			await halfway(before, '#sought');
			await before.locator('#byhand').evaluate((video: HTMLVideoElement) => video.play());
			await retry(async () => expect(await clips(before, 'video')).toEqual(['runs', 'runs', 'stands midway']));
			await retry(async () => expect(await clips(after, 'video')).toEqual(['stands at the start', 'stands at the start', 'stands at the start']));
			await tab.getByRole('tab', { name: 'After' }).click();
			await retry(async () => expect(await clips(after, 'video')).toEqual(['runs', 'stands at the start', 'stands at the start']));
			await retry(async () => expect(await clips(before, 'video')).toEqual(['stands at the start', 'stands at the start', 'stands at the start']));
			await tab.getByRole('tab', { name: 'Before' }).click();
			await retry(async () => expect((await clips(before, 'video')).slice(0, 2)).toEqual(['runs', 'runs']));
			await retry(async () => expect(await clips(after, 'video')).toEqual(['stands at the start', 'stands at the start', 'stands at the start']));
		});

		test('a video that a hidden page starts by itself waits for its tab', async () => {
			const { page: tab } = await open([
				{ label: 'Still', content: page('<h1>Still</h1>') },
				{ label: 'Film', content: { page: `<h1>Film</h1><video muted loop playsinline src="${CLIP}"></video><script>const film = document.querySelector('video'); film.addEventListener('pause', () => { document.body.dataset.stopped = ''; }); setTimeout(() => film.play().catch(() => {}), 200);</script>`, script: true } },
			]);
			const film = await preview(tab, 1);
			await film.locator('body[data-stopped]').waitFor({ state: 'attached' });
			expect(await clips(film, 'video')).not.toEqual(['runs']);
			await tab.getByRole('tab', { name: 'Film' }).click();
			await retry(async () => expect(await clips(film, 'video')).toEqual(['runs']));
		});

		test('a running gallery video goes back to the beginning when its tab hides and starts again when it shows', async () => {
			const clip = { type: 'video/mp4', bytes: new Uint8Array(readFileSync(new URL('./testdata/clip.mp4', import.meta.url))) };
			const { page: tab } = await open([{ label: 'Film', content: { gallery: [{ media: 0, type: 'video/mp4' }] } }, { label: 'Notes', content: { markdown: 'Text' } }], { media: [clip] });
			await halfway(tab, '.gallery video');
			await tab.locator('.gallery video').evaluate(async (video: HTMLVideoElement) => {
				video.muted = true;
				video.playbackRate = 0.1;
				await video.play();
			});
			await tab.getByRole('tab', { name: 'Notes' }).click();
			await retry(async () => expect(await clips(tab, '.gallery video')).toEqual(['stands at the start']));
			await tab.getByRole('tab', { name: 'Film' }).click();
			await retry(async () => expect(await clips(tab, '.gallery video')).toEqual(['runs']));
		});

		test('images and styles of another host load in a page without scripts and in a Markdown tab', async () => {
			const { page: tab } = await open([
				{ label: 'A', content: page(`<link rel="stylesheet" href="${ELSEWHERE}/style.css"><h1>A</h1><img src="${ELSEWHERE}/dot.png">`) },
				{ label: 'Notes', content: { markdown: `![dot](${ELSEWHERE}/dot.png)` } },
			]);
			const frame = await preview(tab, 0);
			await frame.waitForFunction(() => document.querySelector('img')?.naturalWidth === 1);
			expect(await frame.locator('h1').evaluate((node) => getComputedStyle(node).color)).toBe('rgb(1, 2, 3)');
			await tab.waitForFunction(() => document.querySelector<HTMLImageElement>('.markdown img')?.naturalWidth === 1);
		});

		test('a script page runs every form of script', async () => {
			const board = `<h1>A</h1><script>function mark(name) { var data = document.documentElement.dataset; data[name] = String(Number(data[name] || 0) + 1); }</script>
<button id="handler" onclick="mark('handler')">H</button><a id="code" href="javascript:mark('code')">C</a><a id="self" href="javascript:void%20mark('self')" target="_self">S</a>
<form action="javascript:mark('form')"><button id="form">F</button></form><img src="data:," onerror="mark('error')"><script src="${ELSEWHERE}/lib.js"></script><script type="module">mark('module')</script><script>
mark('inline');
var added = document.createElement('script');
added.textContent = "mark('added')";
document.head.append(added);
eval("mark('eval')");
fetch('${ELSEWHERE}/data').then(function (response) { return response.text(); }).then(function (text) { document.documentElement.dataset.fetched = text; });
addEventListener('load', function () { mark('loaded'); });
</script>`;
			const { page: tab } = await open(scripted(board));
			const frame = await preview(tab, 0);
			for (const id of ['handler', 'code', 'self', 'form']) await frame.locator(`#${id}`).click();
			const ran = Object.fromEntries(['handler', 'code', 'self', 'form', 'error', 'module', 'inline', 'added', 'eval', 'loaded'].map((name) => [name, '1']));
			const all = { ...ran, remote: 'ran', fetched: 'got' };
			await frame.waitForFunction((names) => names.every((name) => name in document.documentElement.dataset), Object.keys(all));
			expect(await frame.evaluate(() => ({ ...document.documentElement.dataset }))).toEqual(all);
			expect(await noticeOf(tab)).toBeNull();
		});

		test('a script page asks with confirm, copies text and fills the screen', async () => {
			const board = `<h1>A</h1><button id="ask" onclick="document.documentElement.dataset.sure = confirm('Sure?')">Ask</button>
<button id="copy" onclick="navigator.clipboard.writeText('board state').then(function () { document.documentElement.dataset.copied = 'yes'; }, function (error) { document.documentElement.dataset.copied = String(error); })">Copy</button>
<button id="full" onclick="document.documentElement.requestFullscreen().then(function () { document.documentElement.dataset.full = 'yes'; }, function (error) { document.documentElement.dataset.full = String(error); })">Full</button>`;
			const { page: tab } = await open(scripted(board), engine === chromium ? { permissions: ['clipboard-read', 'clipboard-write'] } : {});
			tab.on('dialog', (dialog) => void dialog.accept());
			const frame = await preview(tab, 0);
			for (const id of ['ask', 'copy', 'full']) await frame.locator(`#${id}`).click();
			await frame.waitForFunction(() => document.documentElement.dataset.full !== undefined && document.documentElement.dataset.copied !== undefined);
			expect(await frame.evaluate(() => ({ ...document.documentElement.dataset }))).toEqual({ sure: 'true', copied: 'yes', full: 'yes' });
		});

		test('localStorage and sessionStorage keep values in a script page until it loads again', async () => {
			const board = `<h1>A</h1><script>
localStorage.setItem('count', 1);
localStorage.draft = 'text';
sessionStorage.setItem('count', 2);
document.documentElement.dataset.store = JSON.stringify([localStorage.getItem('count'), localStorage.getItem('draft'), localStorage.length, localStorage.key(0), sessionStorage.count, localStorage.getItem('gone'), Object.keys(localStorage)]);
localStorage.removeItem('count');
delete localStorage.draft;
sessionStorage.clear();
document.documentElement.dataset.left = String(localStorage.length + sessionStorage.length);
</script>`;
			const { page: tab } = await open(scripted(board));
			const dataset = await (await preview(tab, 0)).evaluate(() => ({ ...document.documentElement.dataset }));
			expect(JSON.parse(dataset.store ?? 'null')).toEqual(['1', 'text', 2, 'count', '2', null, ['count', 'draft']]);
			expect(dataset.left).toBe('0');
		});

		test('a script page reaches no launch data: not in its storage, its parent, its address, a second copy of the view or the host', async () => {
			const { page: tab } = await open([...scripted('<h1>A</h1>'), { label: 'B', content: page('<h1>B</h1>') }], { question: 'Ship it?', choice: { once: false, options: [{ index: 0, label: 'Yes', tab: 'A' }, { index: 1, label: 'No', tab: 'B' }] } });
			const reach = () =>
				tab.locator(frameSelector(0)).elementHandle().then((handle) => handle?.contentFrame()).then((frame) =>
					frame?.evaluate(async (id) => {
						const attempt = async (read: () => unknown) => {
							try {
								return String((await read()) ?? 'absent');
							} catch {
								return 'blocked';
							}
						};
						return {
							telegram: await attempt(() => Reflect.get(parent, 'Telegram')),
							storage: await attempt(() => parent.sessionStorage.getItem('__telegram__initParams')),
							dom: await attempt(() => parent.document.title),
							address: [location.href, document.referrer, document.baseURI].some((text) => text.includes('tgWebAppData')) ? 'launch data' : 'clean',
							view: await attempt(async () => (await fetch(`/api/view?v=${id}`)).text()),
							answer: await attempt(async () => (await fetch(`/api/answer?v=${id}&q=ask1&n=0&c=${'x'.repeat(22)}`, { method: 'POST' })).text()),
						};
					}, ID),
				);
			const refusal = expect.stringMatching(/^(blocked|{"error":"Authorization is tma <initData>"})$/);
			const blocked = { telegram: 'blocked', storage: 'blocked', dom: 'blocked', address: 'clean', view: refusal, answer: refusal };
			await preview(tab, 0);
			expect(await reach()).toEqual(blocked);
			await (await preview(tab, 0)).evaluate(() => void (location.href = '/')).catch(() => undefined);
			await tab.frameLocator(frameSelector(0)).locator('#view .state').waitFor();
			expect(await reach()).toEqual({ ...blocked, view: refusal, answer: refusal });
			expect(await tab.frameLocator(frameSelector(0)).locator('body').evaluate(() => { try { return sessionStorage.getItem('__telegram__initParams'); } catch { return 'blocked'; } })).toBe('blocked');
		});

		test('a page reloads and goes back to itself', async () => {
			const { page: tab } = await open(scripted('<h1>A</h1><input id="field">'));
			const shown = tab.frameLocator(frameSelector(0));
			await shown.locator('#field').fill('typed');
			await (await preview(tab, 0)).evaluate(() => location.reload()).catch(() => undefined);
			await shown.locator('#field').waitFor();
			await retry(async () => expect(await shown.locator('#field').inputValue()).toBe(''));
			await (await preview(tab, 0)).evaluate(() => void (location.href = '/api/version')).catch(() => undefined);
			await shown.getByText('formats').waitFor();
			await tab.locator(frameSelector(0)).elementHandle().then((handle) => handle?.contentFrame()).then((frame) => frame?.evaluate(() => history.back())).catch(() => undefined);
			await shown.locator('#field').waitFor({ timeout: 900 });
			expect(await noticeOf(tab)).toBeNull();
		});

		test('a page that leaves the view comes back by itself once, and then at a tap', async () => {
			const { page: tab } = await open(scripted('<h1>A</h1>'));
			const shown = tab.frameLocator(frameSelector(0));
			const leave = async () => {
				await (await preview(tab, 0)).evaluate(() => void (location.href = '/api/version')).catch(() => undefined);
				await shown.getByText('formats').waitFor();
			};
			await leave();
			await shown.locator('h1').waitFor();
			expect(await noticeOf(tab)).toBeNull();
			await leave();
			await tab.getByRole('button', { name: 'Show the page again' }).click();
			await shown.locator('h1').waitFor();
			expect(await noticeOf(tab)).toBeNull();
		});

		test('a script that sends the page to another address shows that address below the page, which stays', async () => {
			const { page: tab, requests } = await open(scripted(`<h1>A</h1><button id="go" onclick="location.href = '${ELSEWHERE}/data'">Go</button>`));
			await (await preview(tab, 0)).locator('#go').click();
			await tab.getByText(`This link does not open here: ${ELSEWHERE}`).waitFor();
			await tab.frameLocator(frameSelector(0)).locator('h1').waitFor();
			expect(requests).not.toContain(`${ELSEWHERE}/data`);
		});

		test('in Telegram Web, which frames the view, a page shows', async () => {
			const { page: tab } = await open(scripted('<h1>A</h1>'));
			const address = tab.url();
			await context?.route('https://web.telegram.org/**', (route) => route.fulfill({ contentType: 'text/html', body: `<iframe src="${address}"></iframe>` }));
			await tab.goto('https://web.telegram.org/k/');
			await tab.frameLocator('iframe').frameLocator('#panels iframe').locator('h1').waitFor({ state: 'attached' });
		});

		const LINKS = [
			'<h1>A</h1><style>a { display: block; height: 40px; }</style>',
			'<a id="web" href="https://github.com/acme/app/pull/1"><b id="nested">PR 1</b></a>',
			'<a id="blank" href="https://github.com/acme/app/pull/2" target="_blank">PR 2</a>',
			'<a id="chat" href="t.me/acme/3">Post 3</a>',
			'<svg width="80" height="40"><a id="node" xlink:href="https://github.com/acme/app/pull/4"><rect width="80" height="40"/></a></svg>',
			'<a id="code" href="javascript:void(0)">Code</a>',
			'<a id="file" href="file:///etc/hosts">File</a>',
			'<a id="path" href="/api/view">Path</a>',
			'<a id="part" href="#r%C3%A9sum%C3%A9">Résumé</a><div style="height: 3000px"></div><p id="résumé">End</p><a id="up" href="#top">Top</a>',
		].join('');
		const FORMS = `<h1>A</h1>
<form id="search" action="https://example.com/find?old=1"><input name="q" value="a b&c"><button id="find" name="by" value="date">Find</button></form>
<form id="kept" action="https://example.com/kept"><button id="keep">Keep</button></form>
<form id="posted" action="https://example.com/post" method="post"><button id="post">Post</button></form>
<form id="bare"><button id="own">Own</button></form>
<dialog id="box"><form method="dialog"><button id="close">Close</button></form></dialog>
<button id="direct" onclick="document.getElementById('search').submit()">Direct</button><script>
document.getElementById('kept').addEventListener('submit', function (event) { event.preventDefault(); document.documentElement.dataset.kept = 'ran'; });
</script>`;

		test('a form that asks another host opens the resulting address through Telegram, also when a script submits it', async () => {
			const { page: tab } = await open(scripted(FORMS));
			const frame = await preview(tab, 0);
			await frame.locator('#find').click();
			await tab.waitForFunction(() => Reflect.get(window, 'opened').length === 1);
			await frame.locator('#direct').click();
			await tab.waitForFunction(() => Reflect.get(window, 'opened').length === 2);
			expect(await opened(tab)).toEqual(['https://example.com/find?q=a+b%26c&by=date', 'https://example.com/find?q=a+b%26c']);
			expect(await frame.locator('h1').textContent()).toBe('A');
			expect(await frame.locator('#search').getAttribute('target')).toBeNull();
		});

		test('a page with a base address opens its relative links, windows and forms there', async () => {
			const { page: tab } = await open(
				scripted(`<base href="https://example.com/docs/"><h1>A</h1><a id="link" href="guide">Guide</a><button id="window" onclick="window.open('../faq')">FAQ</button><form action="search"><input name="q" value="cat"><button id="find">Find</button></form><a id="part" href="#end">End</a><div style="height: 3000px"></div><p id="end">End</p>`),
			);
			const frame = await preview(tab, 0);
			await frame.locator('#part').click();
			await frame.waitForFunction(() => scrollY > 0);
			for (const id of ['link', 'window', 'find']) await frame.locator(`#${id}`).click();
			await tab.waitForFunction(() => Reflect.get(window, 'opened').length === 3);
			expect(await opened(tab)).toEqual(['https://example.com/docs/guide', 'https://example.com/faq', 'https://example.com/docs/search?q=cat']);
		});

		test.if(engine === chromium)('a link that gets its file at the click downloads it without a line below the page', async () => {
			const { page: tab } = await open(scripted(`<h1>A</h1><a id="filled" href="#" onclick="this.href = 'data:text/plain,filled'; this.download = 'filled.txt'">Filled</a>`));
			const frame = await preview(tab, 0);
			const [file] = await Promise.all([tab.waitForEvent('download'), frame.locator('#filled').click()]);
			expect(file.suggestedFilename()).toBe('filled.txt');
			await drain(tab);
			expect(await noticeOf(tab)).toBeNull();
		});

		test('on a phone a download opens the share sheet, and a file it refuses shows its name', async () => {
			const { page: tab } = await open(
				scripted(`<h1>A</h1><a id="data" download="note.txt" href="data:text/plain,hello">Note</a><button id="made" onclick="table()">Table</button>
<a id="filled" href="#" onclick="this.href = 'data:text/plain,filled'; this.download = 'filled.txt'">Filled</a><button id="kept" onclick="table('kept.csv', true)">Kept</button><script>
function table(name, keep) {
	var link = document.createElement('a');
	link.addEventListener('click', function (event) { document.documentElement.dataset.heard = link.download; if (keep) event.preventDefault(); });
	link.href = URL.createObjectURL(new Blob(['1,2'], { type: 'text/csv' }));
	link.download = name || 'table.csv';
	link.click();
	URL.revokeObjectURL(link.href);
}
Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
Object.defineProperty(navigator, 'share', { configurable: true, value: async (data) => { document.documentElement.dataset.shared = data.files[0].name + ' ' + data.files[0].type + ' ' + (await data.files[0].text()); } });
</script>`),
			);
			const frame = await preview(tab, 0);
			await frame.locator('#data').click();
			await frame.waitForFunction(() => document.documentElement.dataset.shared === 'note.txt text/plain hello');
			await frame.locator('#made').click();
			await frame.waitForFunction(() => document.documentElement.dataset.shared === 'table.csv text/csv 1,2');
			await frame.locator('#kept').click();
			expect(await frame.evaluate(() => document.documentElement.dataset.heard)).toBe('kept.csv');
			await frame.locator('#filled').click();
			await frame.waitForFunction(() => document.documentElement.dataset.shared !== 'table.csv text/csv 1,2');
			expect(await frame.evaluate(() => document.documentElement.dataset.shared)).toBe('filled.txt text/plain filled');
			expect(await noticeOf(tab)).toBeNull();
			await frame.evaluate(() => Object.defineProperty(navigator, 'share', { value: () => Promise.reject(new TypeError('refused')) }));
			await frame.locator('#made').click();
			await tab.getByText('This link does not open here: table.csv').waitFor();
			await frame.evaluate(() => Reflect.get(window, 'table')('t.me/acme'));
			await tab.getByText('This link does not open here: t.me/acme').waitFor();
			expect(await opened(tab)).toEqual([]);
		});

		test('a form that its page handles stays with the page, a dialog closes, and any other form shows a line', async () => {
			const { page: tab } = await open(scripted(FORMS));
			const frame = await preview(tab, 0);
			await frame.locator('#keep').click();
			await frame.waitForFunction(() => document.documentElement.dataset.kept === 'ran');
			await frame.locator('#box').evaluate((box: HTMLDialogElement) => box.showModal());
			await frame.locator('#close').click();
			await frame.waitForFunction(() => !(document.getElementById('box') as HTMLDialogElement).open);
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(await noticeOf(tab)).toBeNull();
			for (const id of ['post', 'own']) {
				await frame.locator(`#${id}`).click();
				await tab.getByText('This form cannot be sent here.').waitFor();
				await frame.evaluate(() => void window.open('https://example.com/clear'));
				await tab.getByText('This form cannot be sent here.').waitFor({ state: 'detached' });
			}
			expect((await opened(tab)).length).toBe(2);
			expect(await frame.locator('h1').textContent()).toBe('A');
		});

		test('window.open opens through Telegram at once, and 6 s after the tap it offers the address as a link', async () => {
			const { page: tab } = await open(scripted(`<h1>A</h1><button id="now" onclick="document.documentElement.dataset.got = String(window.open('https://example.com/now'))">Now</button><button id="late" onclick="setTimeout(function () { window.open('https://example.com/late'); }, 6000)">Late</button>`));
			const frame = await preview(tab, 0);
			await frame.locator('#now').click();
			await tab.waitForFunction(() => Reflect.get(window, 'opened').length === 1);
			expect(await frame.evaluate(() => document.documentElement.dataset.got)).toBe('null');
			await frame.locator('#late').click();
			const link = tab.getByRole('link', { name: 'https://example.com/late' });
			await new Promise((resolve) => setTimeout(resolve, 6500));
			await link.waitFor();
			expect(await opened(tab)).toEqual(['https://example.com/now']);
			await link.click();
			expect(await opened(tab)).toEqual(['https://example.com/now', 'https://example.com/late']);
			expect(await noticeOf(tab)).toBeNull();
			expect(context?.pages().length).toBe(1);
		});

		test('a link that cannot open shows its address below its own page alone', async () => {
			const { page: tab } = await open([{ label: 'A', content: page(LINKS) }, { label: 'B', content: page('<h1>B</h1>') }]);
			const frame = await preview(tab, 0);
			await frame.locator('#file').click();
			await tab.getByText('This link does not open here: file:///etc/hosts').waitFor();
			await tab.getByRole('tab', { name: 'B', exact: true }).click();
			expect(await noticeOf(tab)).toBeNull();
			await tab.getByRole('tab', { name: 'A', exact: true }).click();
			expect(await noticeOf(tab)).toBe('This link does not open here: file:///etc/hosts');
			await frame.locator('#path').click();
			await tab.getByText('This link does not open here: /api/view').waitFor();
			await frame.locator('#web').click();
			await tab.waitForFunction(() => Reflect.get(window, 'opened').length === 1);
			expect(await noticeOf(tab)).toBeNull();
		});

		test('a mail link that nothing opens copies its address or shows it, and the view stays', async () => {
			const { page: tab } = await open([{ label: 'A', content: page('<h1>A</h1><a id="mail" href="mailto:dana@example.com?subject=Hi">Mail</a>') }], engine === chromium ? { permissions: ['clipboard-read', 'clipboard-write'] } : {});
			await (await preview(tab, 0)).locator('#mail').click();
			await tab.locator('.notice', { hasText: 'dana@example.com' }).waitFor();
			if (engine === chromium) {
				expect(await noticeOf(tab)).toBe('Copied: dana@example.com');
				expect(await tab.evaluate(() => navigator.clipboard.readText())).toBe('dana@example.com');
			}
			expect(await tab.frameLocator(frameSelector(0)).locator('h1').textContent()).toBe('A');
		});

		test.each([
			['one page', [page(LINKS)]],
			['several pages', [page(LINKS), page('<h1>B</h1>')]],
			['a script page', [{ page: LINKS, script: true } as StoredContent]],
		])('a tap on a web or Telegram link in %s opens it through Telegram, a part link scrolls, and any other link leaves the page in place', async (_, contents) => {
			const { page: tab } = await open(contents.map((content, i) => ({ label: 'AB'[i] ?? '', content })), { device: 'phone' });
			const frame = await preview(tab, 0);
			for (const id of ['nested', 'blank', 'chat', 'node', 'code', 'file', 'path']) await frame.locator(`#${id}`).tap();
			await tab.waitForFunction(() => Reflect.get(window, 'opened').length === 4);
			expect(await opened(tab)).toEqual(['https://github.com/acme/app/pull/1', 'https://github.com/acme/app/pull/2', 'https://t.me/acme/3', 'https://github.com/acme/app/pull/4']);
			expect(await frame.locator('h1').textContent()).toBe('A');
			expect(context?.pages().length).toBe(1);
			await frame.locator('#part').tap();
			await frame.waitForFunction(() => scrollY > 0);
			await frame.locator('#up').tap();
			await frame.waitForFunction(() => scrollY === 0);
		});

		test('in Telegram on iOS, which opens no mail address, a tap copies it at once', async () => {
			const { page: tab } = await open([{ label: 'A', content: page('<h1>A</h1><a id="mail" href="mailto:dana@example.com?subject=Hi">Mail</a>') }], engine === chromium ? { permissions: ['clipboard-read', 'clipboard-write'] } : {});
			await tab.evaluate(() => {
				Reflect.set(Reflect.get(window, 'Telegram').WebApp, 'platform', 'ios');
				Reflect.set(window, 'setTimeout', () => 0);
			});
			await (await preview(tab, 0)).locator('#mail').click();
			await tab.locator('.notice', { hasText: 'dana@example.com' }).waitFor();
			if (engine === chromium) expect(await noticeOf(tab)).toBe('Copied: dana@example.com');
		});

		test('a script page opens a link while the browser reports a tap, and offers it otherwise', async () => {
			const board = `<h1>A</h1><button id="go">Go</button><a id="own" href="https://example.com/own">Own</a> <a id="card" href="https://example.com/card">Card</a> <a id="late" href="#">Late</a><script>
document.getElementById('go').addEventListener('click', function () { parent.postMessage({ type: 'view-link', href: 'https://example.com/go' }, '*'); });
addEventListener('click', function (event) { if (event.target.id === 'own') event.preventDefault(); });
document.getElementById('card').addEventListener('click', function (event) { event.stopPropagation(); });
document.getElementById('late').addEventListener('click', function (event) { event.target.href = 'https://example.com/late'; event.target.target = 'own'; });
</script>`;
			const { page: tab } = await open([{ label: 'A', content: { page: board, script: true } }]);
			const frame = await preview(tab, 0);
			const active = (isActive: boolean) => tab.evaluate((isActive) => Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive } }) && undefined, isActive);
			await active(false);
			await frame.locator('#go').click();
			await tab.getByRole('link', { name: 'https://example.com/go' }).waitFor();
			expect(await opened(tab)).toEqual([]);
			await active(true);
			await frame.locator('#go').click();
			await frame.locator('#own').click();
			await frame.locator('#card').click();
			await frame.locator('#late').click();
			await tab.waitForFunction(() => Reflect.get(window, 'opened').length === 3);
			expect(await opened(tab)).toEqual(['https://example.com/go', 'https://example.com/card', 'https://example.com/late']);
			expect(await frame.locator('#late').getAttribute('target')).toBe('own');
		});

		const PNG = { type: 'image/png', bytes: new Uint8Array(DOT) };
		const again = (tab: Page) => tab.getByRole('button', { name: 'Try again', exact: true });

		test('a view that gets no answer shows Loading after 300 ms, gives up after 20 s with a button, and the button loads it', async () => {
			let held = true;
			const { page: tab } = await open(stacked([100]), { clock: 'stands', start: 'body', serve: async (url) => held && url.pathname === '/api/view' });
			await tab.clock.runFor(299);
			expect(await tab.locator('#view').textContent()).toBe('');
			await tab.clock.runFor(1);
			expect(await tab.locator('#view').textContent()).toBe('Loading');
			expect(await again(tab).count()).toBe(0);
			await tab.clock.runFor(20_000);
			await tab.getByText('This view could not load.').waitFor();
			expect(await tab.getByText('Loading', { exact: true }).count()).toBe(0);
			held = false;
			await again(tab).click();
			await tab.locator('#panels').waitFor();
			expect(await again(tab).count()).toBe(0);
		});

		test.each(['visibilitychange', 'pageshow'])('a view that failed to load loads by itself on %s', async (name) => {
			let down = true;
			const { page: tab } = await open(stacked([100]), { start: '.state button', serve: async (url, route) => down && url.pathname === '/api/view' && route.abort().then(() => true) });
			down = false;
			await tab.evaluate((name) => (name === 'pageshow' ? window.dispatchEvent(new PageTransitionEvent(name, { persisted: true })) : document.dispatchEvent(new Event(name))), name);
			await tab.locator('#panels').waitFor();
		});

		test('an answer without a reply shows Sending on its button for 20 s, then a line with Try again, and coming back sends nothing', async () => {
			let held = true;
			const posted: string[] = [];
			const { page: tab, answers } = await open(stacked([100, 100]), {
				clock: 'runs',
				question: 'Which one?',
				choice: { once: false, options: [{ index: 0, label: 'A', tab: 'A' }, { index: 1, label: 'B', tab: 'B' }] },
				serve: async (url) => {
					if (url.pathname === '/api/answer') posted.push(url.search);
					return held && url.pathname === '/api/answer';
				},
			});
			await tab.getByRole('button', { name: 'A with changes', exact: true }).click();
			await tab.getByRole('textbox').fill('Darker header');
			await tab.getByRole('button', { name: 'Choose A with changes', exact: true }).click();
			await tab.getByRole('button', { name: 'Sending', exact: true }).waitFor();
			await tab.clock.runFor(20_000);
			await tab.getByText('Your answer may not have arrived.').waitFor();
			expect(await tab.getByRole('textbox').inputValue()).toBe('Darker header');
			held = false;
			await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
			await drain(tab);
			expect(posted).toHaveLength(1);
			await again(tab).click();
			await tab.getByText('Sent. It shows on the message once applied.').waitFor();
			expect(posted).toEqual([posted[0] ?? '', posted[0] ?? '']);
			expect(answers()).toHaveLength(1);
		});

		test('an image that does not load shows a line whose button loads it, in a gallery, a Markdown tab and a page that keeps its typed text', async () => {
			let down = true;
			const tabs: Tab[] = [
				{ label: 'Shots', content: { gallery: [{ media: 0, type: 'image/png', caption: 'Before' }] } },
				{ label: 'Notes', content: { markdown: '![dot](dot.png)', media: { 'dot.png': 1 } } },
				{ label: 'Page', content: page('<h1>A</h1><input id="field"><img id="probed" src="media:2"><img id="loaded" src="media:3"><video id="clip" muted playsinline><source src="media:4" type="video/mp4"></video>') },
			];
			const { page: tab } = await open(tabs, {
				media: [PNG, PNG, PNG, PNG, { type: 'video/mp4', bytes: new Uint8Array(Buffer.from(CLIP.split(',')[1] ?? '', 'base64')) }],
				serve: async (url, route) => down && url.pathname.startsWith('/m/') && !(url.pathname.endsWith('/3') && (await route.request().headerValue('range'))) && route.abort().then(() => true),
			});
			const frame = await preview(tab, 2);
			await frame.locator('#field').fill('half a sentence');
			const drawn = (index: number) => tab.waitForFunction((index) => document.querySelector<HTMLImageElement>(`#panels > section:nth-child(${index}) img`)?.naturalWidth === 1, index);
			for (const index of [1, 2]) expect(await tab.locator(`#panels > section:nth-child(${index}) .notice`).textContent()).toBe('This image or video could not load.Try again');
			await tab.getByRole('tab', { name: 'Page' }).click();
			await retry(async () => expect(await tab.locator('#stage > .notice').textContent()).toBe('This image or video could not load.Try again'));
			await frame.waitForFunction(() => document.querySelector<HTMLImageElement>('#loaded')?.complete);
			await drain(tab);
			down = false;
			await tab.locator('#stage > .notice button').click();
			await frame.waitForFunction(() => [...document.images].every((image) => image.naturalWidth === 1) && (document.querySelector('video')?.readyState ?? 0) > 0);
			await retry(async () => expect(await tab.locator('#stage > .notice').isHidden()).toBe(true));
			expect(await frame.locator('#field').inputValue()).toBe('half a sentence');
			for (const index of [1, 2]) {
				await tab.locator(`#panels > section:nth-child(${index}) .notice button`).evaluate((button: HTMLElement) => button.click());
				await drawn(index);
			}
			expect(await tab.locator('#panels .notice').count()).toBe(0);
		});

		test('an image that fails 24 hours after the view opened says to open the view again, without a button', async () => {
			let down = false;
			const { page: tab } = await open([{ label: 'Shots', content: { gallery: [{ media: 0, type: 'image/png' }] } }], { clock: 'runs', media: [PNG], serve: async (url, route) => down && url.pathname.startsWith('/m/') && route.abort().then(() => true) });
			await tab.waitForFunction(() => document.querySelector<HTMLImageElement>('.gallery img')?.naturalWidth === 1);
			await tab.clock.setSystemTime(Date.now() + 86_400_000);
			down = true;
			await tab.locator('.gallery img').evaluate((image: HTMLImageElement) => void (image.src += '&t=1'));
			await tab.getByText('Open the view again from the chat to see this image or video.').waitFor();
			expect(await again(tab).count()).toBe(0);
		});

		test('the 101st image of a page loads', async () => {
			const { page: tab } = await open([{ label: 'A', content: page('<h1>A</h1><img src="media:100">') }], { media: Array.from({ length: 101 }, () => PNG) });
			await (await preview(tab, 0)).waitForFunction(() => document.images[0]?.naturalWidth === 1);
		});

		test('a link of a Markdown tab, a question and the line below a page is a link with its address, and a tap and Enter open it through Telegram', async () => {
			const { page: tab } = await open(
				[
					{ label: 'Notes', content: { markdown: '[docs](https://example.com/docs)' } },
					{ label: 'Page', content: { page: '<h1>A</h1><button id="late" onclick="parent.postMessage({ type: \'view-link\', href: \'https://example.com/late\' }, \'*\')">Late</button>', script: true } },
				],
				{ question: 'See [the chat](t.me/acme)' },
			);
			const address = tab.url();
			const links = () => tab.locator('.link').evaluateAll((nodes) => nodes.map((node) => [node.tagName, node.getAttribute('href')]));
			await (await preview(tab, 1)).locator('#late').evaluate((button: HTMLElement) => button.click());
			await tab.getByRole('tab', { name: 'Page' }).click();
			await tab.getByRole('link', { name: 'https://example.com/late' }).waitFor();
			expect(await links()).toEqual([['A', 'https://t.me/acme'], ['A', 'https://example.com/docs'], ['A', 'https://example.com/late']]);
			await tab.getByRole('link', { name: 'https://example.com/late' }).click();
			await tab.getByRole('tab', { name: 'Notes' }).click();
			await tab.getByRole('link', { name: 'docs' }).click();
			await tab.getByRole('link', { name: 'the chat' }).press('Enter');
			expect(await opened(tab)).toEqual(['https://example.com/late', 'https://example.com/docs', 'https://t.me/acme']);
			expect(tab.url()).toBe(address);
		});

		test.each(['ios', 'android'])('a mail link of a Markdown tab on %s, where nothing opens it, copies its address or shows it', async (platform) => {
			const { page: tab } = await open([{ label: 'A', content: { markdown: '[Mail](mailto:dana@example.com?subject=Hi)' } }], engine === chromium ? { permissions: ['clipboard-read', 'clipboard-write'] } : {});
			await tab.evaluate((platform) => Reflect.set(Reflect.get(window, 'Telegram').WebApp, 'platform', platform), platform);
			await tab.getByRole('link', { name: 'Mail' }).click();
			await tab.locator('#stage > .notice', { hasText: 'dana@example.com' }).waitFor();
			if (engine === chromium) expect(await noticeOf(tab)).toBe('Copied: dana@example.com');
			expect(await opened(tab)).toEqual([]);
		});

		test('in landscape the page keeps 40 % of the height while a comment is typed, and Cancel brings the tabs and the question back', async () => {
			const { page: tab } = await open(stacked([2000, 2000]), { device: 'phone', question: LONG, choice: { once: false, options: [{ index: 0, label: 'A', tab: 'A' }, { index: 1, label: 'B', tab: 'B' }] } });
			await tab.setViewportSize({ width: 844, height: 390 });
			await tab.evaluate(() => [['safe-area-inset-top', 46], ['safe-area-inset-bottom', 21]].forEach(([name, px]) => document.documentElement.style.setProperty(`--tg-${name}`, `${px}px`)));
			await tab.locator('#ask').click();
			await settle(tab);
			await tab.getByRole('button', { name: 'A with changes', exact: true }).click();
			await tab.getByRole('textbox').fill('Darker header, no logo');
			for (const height of [390, 240]) {
				await tab.setViewportSize({ width: 844, height });
				await retry(async () => expect(await frameHeight(tab)).toBeGreaterThanOrEqual(height * 0.4));
				const bottom = await tab.locator('#actions').evaluate((bar) => bar.getBoundingClientRect().bottom);
				expect(bottom).toBeLessThanOrEqual(height - 21);
			}
			await tab.getByRole('button', { name: 'Cancel' }).click();
			expect([await tab.locator('#tabs').isVisible(), await tab.locator('#question').isVisible()]).toEqual([true, true]);
		});

		const PAD = { width: 1194, height: 834 };
		const UPRIGHT = { width: 834, height: 1194 };
		const boxOf = async (locator: ReturnType<Page['locator']>) => {
			const box = await locator.boundingBox();
			if (!box) throw new Error('not in sight');
			return { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height, height: box.height };
		};
		const pageBox = async (tab: Page) => boxOf(tab.locator(frameSelector(await position(tab))));
		async function answerPlace(tab: Page, name = 'Choose A') {
			const [answer, last, shown] = [await boxOf(tab.getByRole('button', { name, exact: true })), await boxOf(tab.getByRole('tab').last()), await pageBox(tab)];
			if (answer.top >= shown.bottom) return 'below the page';
			return answer.left >= last.right && Math.abs(answer.top + answer.bottom - last.top - last.bottom) <= 2 ? 'beside the tabs' : 'elsewhere';
		}
		const askedOf = (tabs: Tab[]): ChoiceBinding => ({ once: false, options: tabs.map(({ label }, index) => ({ index, label, tab: label })) });
		const CARDS = options('Cards', 'Banner', 'Links');
		const asking = { question: 'Which mock?', choice: MOCKS };

		test('a phone that turns shows the answer buttons beside the tabs, also when the window is high for a moment', async () => {
			const { page: tab } = await open(CARDS, { ...asking, device: 'phone' });
			expect(await answerPlace(tab)).toBe('below the page');
			for (const height of [1000, 390]) {
				await tab.setViewportSize({ width: 844, height });
				await tab.waitForFunction((size) => window.innerHeight === size, height);
				await tab.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
			}
			await retry(async () => expect(await answerPlace(tab)).toBe('beside the tabs'));
		});

		test('a phone that reports its new width after the page has it shows the answer buttons beside the tabs', async () => {
			const { page: tab } = await open(CARDS, { ...asking, device: 'phone' });
			await tab.evaluate(() => Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => 390 }));
			await tab.setViewportSize({ width: 844, height: 390 });
			await tab.waitForFunction(() => document.getElementById('stage')?.clientWidth === 844);
			await tab.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
			await tab.evaluate(() => {
				Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => 844 });
				window.dispatchEvent(new Event('resize'));
			});
			await retry(async () => expect(await answerPlace(tab)).toBe('beside the tabs'));
		});

		test.each([[1194, 834], [1366, 1024], [844, 390]])('at %dx%d the answer buttons end the row of the tabs, and the page reaches the bottom of the window', async (width, height) => {
			const { page: tab } = await open(CARDS, { ...asking, viewport: { width, height } });
			await preview(tab, 0);
			expect(await answerPlace(tab)).toBe('beside the tabs');
			const [pick, change] = [await boxOf(tab.getByRole('button', { name: 'Choose A', exact: true })), await boxOf(tab.getByRole('button', { name: 'A with changes', exact: true }))];
			expect([change.right, change.top, pick.right < change.left]).toEqual([width - 12, pick.top, true]);
			expect(Math.min(pick.height, change.height)).toBeGreaterThanOrEqual(44);
			expect((await pageBox(tab)).bottom).toBe(height);
			await tab.getByRole('tab', { name: 'C Links' }).click();
			expect((await boxOf(tab.getByRole('button', { name: 'Choose C', exact: true }))).left).toBe(pick.left);
		});

		test.each([[390, 844], [834, 1194]])('at %dx%d the answer buttons share the width below the page', async (width, height) => {
			const { page: tab } = await open(CARDS, { ...asking, viewport: { width, height } });
			await preview(tab, 0);
			expect(await answerPlace(tab)).toBe('below the page');
			const [pick, change, shown] = [await boxOf(tab.getByRole('button', { name: 'Choose A', exact: true })), await boxOf(tab.getByRole('button', { name: 'A with changes', exact: true })), await pageBox(tab)];
			expect([pick.left, change.left - pick.right, change.right, pick.bottom, pick.top - shown.bottom]).toEqual([12, 8, width - 12, height - 12, 10]);
		});

		const NAMES = ['A long name for the first of the mocks', 'A long name for the second of the mocks'];
		test.each([
			['many tabs', [...options('Cards', 'Banner'), ...Array.from({ length: 9 }, (_, index): Tab => ({ label: `State ${index + 1}`, content: page('<h1>State</h1>'), role: 'comparison' }))], 'Choose A'],
			['long tab names', options(...['first', 'second', 'third'].map((nth) => `A rather long name for the ${nth} of the mocks`)), 'Choose A'],
			['long option names in the buttons', NAMES.map((label): Tab => ({ label, content: page('<h1>Mock</h1>') })), `Choose ${NAMES[0]}`],
		])('with %s the buttons stay below the page until the window is wide enough for the row', async (_, tabs, name) => {
			const { page: tab } = await open(tabs, { question: 'Which mock?', choice: askedOf(tabs.filter(({ role }) => role !== 'comparison')), viewport: PAD });
			await preview(tab, 0);
			expect(await answerPlace(tab, name)).toBe('below the page');
			await tab.setViewportSize({ width: 2000, height: 834 });
			await retry(async () => expect(await answerPlace(tab, name)).toBe('beside the tabs'));
			await tab.setViewportSize(PAD);
			await retry(async () => expect(await answerPlace(tab, name)).toBe('below the page'));
		});

		test('Tab goes from the tabs to the buttons beside them and then to the page, and in portrait to the page first', async () => {
			const pages = CARDS.map((one): Tab => ({ ...one, content: page('<h1>Mock</h1><a id="link" href="https://example.com/">Link</a>') }));
			const { page: tab } = await open(pages, { ...asking, viewport: PAD });
			await preview(tab, 0);
			const key = engine === webkit ? 'Alt+Tab' : 'Tab';
			const next = async () => {
				await tab.keyboard.press(key);
				return tab.evaluate(() => (document.activeElement?.tagName === 'IFRAME' ? 'the page' : document.activeElement?.textContent));
			};
			await tab.getByRole('tab').last().focus();
			expect([await next(), await next(), await next()]).toEqual(['Choose A', 'A with changes', 'the page']);
			await tab.setViewportSize(UPRIGHT);
			await retry(async () => expect(await answerPlace(tab)).toBe('below the page'));
			await tab.getByRole('tab').last().focus();
			expect(await next()).toBe('the page');
		});

		test('a comment typed while the window turns keeps its text, focus and caret, and is sent', async () => {
			const { page: tab, views } = await open(CARDS, { ...asking, viewport: PAD });
			const field = tab.getByRole('textbox');
			const inSight = async (size: Size) => {
				const [box, submit, shown] = [await boxOf(field), await boxOf(tab.getByRole('button', { name: 'Choose A with changes' })), await pageBox(tab)];
				expect([box, submit].every((one) => one.left >= 0 && one.right <= size.width && one.top >= 0 && one.bottom <= size.height && (one.bottom <= shown.top || one.top >= shown.bottom))).toBe(true);
				return box.top < shown.top ? 'above the page' : 'below the page';
			};
			await tab.getByRole('button', { name: 'A with changes', exact: true }).click();
			await tab.keyboard.type('Darker logo');
			for (let i = 0; i < 'logo'.length; i++) await tab.keyboard.press('ArrowLeft');
			expect(await inSight(PAD)).toBe('above the page');
			await tab.setViewportSize(UPRIGHT);
			await retry(async () => expect(await inSight(UPRIGHT)).toBe('below the page'));
			await tab.keyboard.type('header, ');
			await tab.setViewportSize(PAD);
			await retry(async () => expect(await inSight(PAD)).toBe('above the page'));
			await tab.keyboard.type('no ');
			expect(await field.inputValue()).toBe('Darker header, no logo');
			await tab.getByRole('button', { name: 'Choose A with changes' }).click();
			await tab.getByText('Sent.').waitFor();
			expect(await views.choices()).toMatchObject({ choices: [{ index: 0, comment: 'Darker header, no logo' }] });
		});

		test('a keyboard over a tablet in portrait leaves the comment below the page, and one in landscape leaves room for the page', async () => {
			const { page: tab } = await open(CARDS, { ...asking, viewport: UPRIGHT });
			// Playwright makes the screen as small as the window; a keyboard leaves the screen as it is.
			await tab.evaluate((value) => Object.defineProperty(window, 'screen', { value }), UPRIGHT);
			await tab.getByRole('button', { name: 'A with changes', exact: true }).click();
			const places: boolean[] = [];
			for (const height of [760, 1194]) {
				await tab.setViewportSize({ width: 834, height });
				await retry(async () => expect((await boxOf(tab.locator('#actions'))).bottom).toBe(height));
				places.push((await boxOf(tab.getByRole('textbox'))).top >= (await pageBox(tab)).bottom);
			}
			expect(places).toEqual([true, true]);
			await tab.setViewportSize({ width: 1194, height: 430 });
			await retry(async () => expect((await boxOf(tab.getByRole('textbox'))).bottom).toBeLessThanOrEqual((await pageBox(tab)).top));
			expect((await pageBox(tab)).height).toBeGreaterThan(430 * 0.4);
			await tab.setViewportSize(PAD);
			await tab.getByRole('button', { name: 'Cancel' }).click();
			await retry(async () => expect(await answerPlace(tab)).toBe('beside the tabs'));
			expect(await tab.evaluate(() => document.activeElement?.textContent)).toBe('A with changes');
		});

		test('an answer on its way, one that failed and one that arrived show at the buttons before and after the window turns', async () => {
			const posted: string[] = [];
			let fail = () => {};
			const failed = new Promise<void>((resolve) => { fail = resolve; });
			const { page: tab, answers } = await open(CARDS, {
				...asking,
				viewport: PAD,
				serve: async (url, route) => {
					if (url.pathname !== '/api/answer' || posted.push(url.search) > 1) return false;
					await failed;
					return route.abort().then(() => true);
				},
			});
			const line = tab.locator('.hint');
			const lineIs = async () => ((await boxOf(line)).bottom <= (await pageBox(tab)).top ? 'above the page' : 'below the page');
			await tab.getByRole('button', { name: 'Choose A', exact: true }).click();
			expect(await answerPlace(tab, 'Sending')).toBe('beside the tabs');
			await tab.setViewportSize(UPRIGHT);
			await retry(async () => expect(await answerPlace(tab, 'Sending')).toBe('below the page'));
			fail();
			await tab.getByText('Your answer may not have arrived.').waitFor();
			expect(await lineIs()).toBe('below the page');
			await tab.setViewportSize(PAD);
			await retry(async () => expect(await lineIs()).toBe('above the page'));
			expect(await answerPlace(tab)).toBe('beside the tabs');
			await tab.getByRole('button', { name: 'Try again', exact: true }).click();
			await tab.getByText('Sent.').waitFor();
			expect(await lineIs()).toBe('above the page');
			expect(posted).toEqual([posted[0] ?? '', posted[0] ?? '']);
			expect(answers()).toHaveLength(1);
		});

		test('a question that was replaced meanwhile keeps the typed comment and the reason in sight on both sides of a turn, and a closed one shows no buttons', async () => {
			const { page: tab } = await open(CARDS, { ...asking, viewport: PAD, serve: async (url, route) => url.pathname === '/api/answer' && route.fulfill({ status: 409, body: '{}' }).then(() => true) });
			await tab.getByRole('button', { name: 'A with changes', exact: true }).click();
			await tab.getByRole('textbox').fill('Darker header');
			await tab.getByRole('button', { name: 'Choose A with changes' }).click();
			await tab.getByText('This view changed.').waitFor();
			for (const size of [PAD, UPRIGHT, PAD]) {
				await tab.setViewportSize(size);
				await retry(async () => expect((await boxOf(tab.getByRole('textbox'))).top < (await pageBox(tab)).top).toBe(size === PAD));
				expect([await tab.getByRole('textbox').inputValue(), await tab.locator('.hint').isVisible(), await tab.locator('#actions').getByRole('button').count()]).toEqual(['Darker header', true, 0]);
			}
			await context?.close();
			const { page: closed } = await open(CARDS, { question: 'Which mock?', choice: { ...MOCKS, closed: true }, viewport: PAD });
			await closed.locator('.hint', { hasText: 'closed' }).waitFor();
			expect(await closed.locator('#actions').getByRole('button').count()).toBe(0);
		});

		test('a view that expires keeps a comment typed beside the tabs in sight', async () => {
			const { page: tab } = await open(CARDS, { ...asking, viewport: PAD, clock: 'runs' });
			await tab.getByRole('button', { name: 'A with changes', exact: true }).click();
			await tab.getByRole('textbox').fill('Darker header');
			await tab.clock.setSystemTime(Date.now() + 2 * 86_400_000);
			await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
			await tab.getByText('This view expired.').waitFor();
			const field = await boxOf(tab.getByRole('textbox'));
			expect([await tab.getByRole('textbox').inputValue(), field.left, field.right, field.bottom <= PAD.height]).toEqual(['Darker header', 12, PAD.width - 12, true]);
		});

		test('a choice already made keeps its check and can be changed beside the tabs', async () => {
			const { page: tab, views } = await open(CARDS, { ...asking, viewport: PAD, query: [['r', ''], ['c', 'B: Banner']] });
			await selected(tab, 'B Banner');
			expect(await tab.getByRole('tab', { name: 'B Banner' }).getAttribute('aria-description')).toBe('Chosen');
			await tab.getByRole('tab', { name: 'C Links' }).click();
			expect(await answerPlace(tab, 'Choose C')).toBe('beside the tabs');
			await tab.getByRole('button', { name: 'Choose C', exact: true }).click();
			await tab.getByText('Sent.').waitFor();
			expect(await views.choices()).toMatchObject({ choices: [{ index: 2 }] });
		});

		const lastState = (tab: Page) =>
			tab.evaluate(async () => {
				await Promise.all(document.getAnimations().map((one) => one.finished));
				return [...document.querySelectorAll('#tabs [role="tab"], .own, .said p, #picks p, .hint, #stage, #actions button, #actions textarea')]
					.map((node) => ({ node, box: node.getBoundingClientRect() }))
					.filter(({ box }) => box.width > 0)
					.map(({ node, box }) => [node.id || node.textContent, node.getAttribute('aria-description'), getComputedStyle(node).backgroundColor, ...[box.left, box.top, box.right, box.bottom].map(Math.round)].join(' '));
			});
		const closes = (tab: Page) => tab.evaluate(() => Reflect.get(window, 'closes'));
		const middleOf = ({ left, right, top, bottom }: { left: number; right: number; top: number; bottom: number }) => [(left + right) / 2, (top + bottom) / 2].map(Math.round);
		const PORTRAIT = { width: 390, height: 844 };
		async function rowAsItShows(tab: Page) {
			const shown = await tab.evaluateHandle(() => ({
				box: new Promise<{ left: number; right: number; top: number; bottom: number }>((resolve) => {
					new MutationObserver((_records, observer) => {
						const own = document.querySelector('.own');
						if (!own?.firstChild) return;
						observer.disconnect();
						const { left, right, top, bottom } = own.getBoundingClientRect();
						resolve({ left, right, top, bottom });
					}).observe(document.body, { childList: true, subtree: true });
				}),
			}));
			return () => shown.evaluate(({ box }) => box);
		}

		test.each([
			['below the page', PORTRAIT, false],
			['below the page', PORTRAIT, true],
			['beside the tabs', PAD, false],
			['beside the tabs', PAD, true],
		] as const)('%s a stored choice turns the pressed button into the row that the closed question shows, and closes meanwhile (%p, changes: %p)', async (_, viewport, changes) => {
			let store = () => {};
			const stored = new Promise<void>((resolve) => { store = resolve; });
			const eli = { by: 'Eli', user: 112, label: 'Cards', comment: 'Larger icons' };
			const { page: tab, views } = await open(CARDS, { ...asking, viewport, picks: [eli, { by: 'Dana', user: USER, label: 'Not yet' }], wanted: 'Banner', clock: 'stands', serve: async (url) => url.pathname === '/api/answer' && stored.then(() => false) });
			await preview(tab, 1);
			if (changes) {
				await tab.getByRole('button', { name: 'B with changes', exact: true }).click();
				await tab.getByRole('textbox').fill('Darker header');
			}
			await tab.getByRole('button', { name: changes ? 'Choose B with changes' : 'Choose B', exact: true }).click();
			const sending = tab.getByRole('button', { name: 'Sending', exact: true });
			await sending.waitFor();
			const waiting = await lastState(tab);
			expect(waiting.join('\n')).not.toMatch(/Your vote|Chosen/);
			const pressed = middleOf(await boxOf(sending));
			const firstRow = await rowAsItShows(tab);
			store();
			expect(middleOf(await firstRow())).toEqual(pressed);
			expect(await closes(tab)).toBe(0);
			await tab.clock.runFor(STORED.close);
			expect(await closes(tab)).toBe(1);
			const played = await lastState(tab);
			const vote = changes ? 'Your vote: Banner with changes' : 'Your vote: Banner';
			expect(played.filter((line) => /^(Your vote|B Banner Chosen|Eli|Dana)/.test(line)).map((line) => line.replace(/ +(color|rgb).*/, ''))).toEqual(['B Banner Chosen', vote, 'Eli: Cards with changes, “Larger icons”']);
			await views.context(ID, 'ask1', { markdown: 'Which mock?' }, { ...MOCKS, closed: true }, [eli, { by: 'Dana', user: USER, label: 'Banner', ...(changes ? { comment: 'Darker header' } : {}) }]);
			await tab.reload();
			await tab.locator('.own').waitFor();
			await preview(tab, 1);
			await retry(async () => expect(await lastState(tab)).toEqual(played));
		});

		const ELI = { by: 'Eli', user: 112, label: 'Cards', comment: 'Larger icons' };
		const DANA = { by: 'Dana', user: USER, label: 'Banner', comment: 'Darker header' };
		const answering = (tab: Page) =>
			tab.evaluate(() => {
				const seen = (query: string) => [...document.querySelectorAll(query)].filter((node) => node.getBoundingClientRect().width > 0);
				return { chosen: seen('#tabs [data-chosen]').map((node) => node.textContent), others: seen('#picks p, .others p').map((node) => node.textContent), bar: seen('.own, #actions button, #actions .comment, #actions textarea').map((node) => (node instanceof HTMLTextAreaElement ? node.value : node.textContent)) };
			});

		test.each([PORTRAIT, PAD])('an open question at %p opens on the choice of the viewer and shows it where Choose stood, and another tab replaces it', async (viewport) => {
			const { page: tab, views } = await open(CARDS, { ...asking, viewport, picks: [ELI, DANA], wanted: 'Links' });
			await selected(tab, 'B Banner');
			const others = ['Eli: Cards with changes, “Larger icons”'];
			expect(await answering(tab)).toEqual({ chosen: ['B Banner'], others, bar: ['Your vote: B', 'B with changes', '“Darker header”'] });
			const own = await boxOf(tab.locator('.own'));
			await tab.getByRole('tab', { name: 'A Cards' }).click();
			expect(await answering(tab)).toEqual({ chosen: ['B Banner'], others, bar: ['Choose A', 'A with changes'] });
			const choose = await boxOf(tab.getByRole('button', { name: 'Choose A', exact: true }));
			expect([own.left, own.right].map(Math.round)).toEqual([choose.left, choose.right].map(Math.round));
			await tab.getByRole('button', { name: 'Choose A', exact: true }).click();
			await tab.locator('.own', { hasText: 'Your vote: Cards' }).waitFor();
			expect(await answering(tab)).toEqual({ chosen: ['A Cards'], others, bar: ['Your vote: Cards'] });
			expect(await views.choices()).toMatchObject({ choices: [{ index: 0 }] });
		});

		test.each([
			['B Banner', undefined],
			['C Links', 'C Links'],
		])('a question that shows late opens %s where the viewer chose Banner and opened %p before', async (shown, before) => {
			const { page: tab, ask } = await open(CARDS, { ...asking, viewport: PORTRAIT, late: true, picks: [DANA] });
			await selected(tab, 'A Cards');
			if (before) await tab.getByRole('tab', { name: before }).click();
			await ask();
			await tab.locator('#tabs [data-chosen]', { hasText: 'Banner' }).waitFor();
			await selected(tab, shown);
			expect(await tab.locator('.own').isVisible()).toBe(!before);
		});

		test.each([
			['Lighter header', 'Choose B with changes', 'Your vote: Banner with changes', ['“Lighter header”']],
			['', 'Choose B', 'Your vote: Banner', []],
		] as const)('the comment of the own choice opens for a change to %p, and a failure leaves the choice as it was', async (text, submit, vote, said) => {
			let failing = true;
			const { page: tab, views } = await open(CARDS, { ...asking, viewport: PORTRAIT, picks: [DANA], serve: async (url, route) => failing && url.pathname === '/api/answer' && route.fulfill({ status: 503, body: '{}' }).then(() => true) });
			const change = tab.getByRole('button', { name: 'B with changes', exact: true });
			await change.click();
			expect(await answering(tab)).toEqual({ chosen: ['B Banner'], others: [], bar: ['Darker header', 'Choose B with changes', 'Cancel'] });
			expect(await tab.getByRole('button', { name: 'Choose B with changes', exact: true }).isDisabled()).toBe(true);
			await tab.getByRole('textbox').fill(text);
			await tab.getByRole('button', { name: submit, exact: true }).click();
			await tab.getByText('Your answer may not have arrived.').waitFor();
			await tab.getByRole('button', { name: 'Cancel', exact: true }).click();
			expect(await answering(tab)).toEqual({ chosen: ['B Banner'], others: [], bar: ['Your vote: B', 'B with changes', '“Darker header”'] });
			failing = false;
			await change.click();
			expect(await tab.getByRole('textbox').inputValue()).toBe(text);
			await tab.getByRole('button', { name: submit, exact: true }).click();
			await tab.locator('.own', { hasText: vote }).waitFor();
			expect(await answering(tab)).toEqual({ chosen: ['B Banner'], others: [], bar: [vote, ...said] });
			const taken = await views.choices();
			expect(taken.kind === 'ok' && taken.choices.map(({ index, comment }) => [index, comment ?? ''])).toEqual([[1, text]]);
		});

		test.each([
			['Darker header', []],
			['Lighter header', ['Lighter header']],
		] as const)('a view that expires over the comment %p of an own choice keeps it only if it is new', async (text, kept) => {
			const { page: tab } = await open(CARDS, { ...asking, viewport: PORTRAIT, clock: 'runs', picks: [DANA] });
			await tab.getByRole('button', { name: 'B with changes', exact: true }).click();
			await tab.getByRole('textbox').fill(text);
			await tab.clock.setSystemTime(Date.now() + 2 * 86_400_000);
			await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
			await tab.getByText('This view expired.').waitFor();
			expect((await answering(tab)).bar).toEqual([...kept]);
		});

		test.each([
			['while a comparison is open shows its row in place at once and closes the view', false],
			['after the view expired closes the view', true],
		] as const)('a choice stored %s', async (_, expire) => {
			let store = () => {};
			const stored = new Promise<void>((resolve) => { store = resolve; });
			const now: Tab = { label: 'Now', content: page('<h1>Now</h1>'), role: 'comparison' };
			const { page: tab } = await open([...CARDS, now], { ...asking, viewport: PORTRAIT, clock: 'runs', serve: async (url) => url.pathname === '/api/answer' && stored.then(() => false) });
			await tab.getByRole('button', { name: 'Choose A', exact: true }).click();
			await tab.getByRole('tab', { name: 'Now' }).click();
			if (expire) {
				await tab.clock.setSystemTime(Date.now() + 2 * 86_400_000);
				await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
				await tab.getByText('This view expired.').waitFor();
			}
			const firstRow = await rowAsItShows(tab);
			store();
			if (!expire) expect(middleOf(await firstRow())).toEqual(middleOf(await boxOf(tab.locator('.own'))));
			await retry(async () => expect(await closes(tab)).toBe(1));
		});

		test('with reduced motion the pressed button keeps its place and the row stands there at once', async () => {
			let store = () => {};
			const stored = new Promise<void>((resolve) => { store = resolve; });
			const { page: tab } = await open(CARDS, { ...asking, viewport: PORTRAIT, reducedMotion: 'reduce', serve: async (url) => url.pathname === '/api/answer' && stored.then(() => false) });
			const before = await boxOf(tab.getByRole('button', { name: 'Choose A', exact: true }));
			await tab.getByRole('button', { name: 'Choose A', exact: true }).click();
			expect(await boxOf(tab.getByRole('button', { name: 'Sending', exact: true }))).toEqual(before);
			const moving = await tab.evaluateHandle(() => {
				const native = Element.prototype.animate;
				const seen = { count: 0 };
				Element.prototype.animate = function (...args) {
					seen.count++;
					return native.apply(this, args);
				};
				return seen;
			});
			store();
			await tab.locator('.own', { hasText: 'Your vote: Cards' }).waitFor();
			expect(await moving.evaluate(({ count }) => count + document.getAnimations().length)).toBe(0);
		});

		test.each([PORTRAIT, PAD])('a choice that fails at %p brings both buttons back to their places, claims nothing and keeps the comment', async (viewport) => {
			let answer = 503;
			const { page: tab } = await open(CARDS, { ...asking, viewport, serve: async (url, route) => url.pathname === '/api/answer' && route.fulfill({ status: answer, body: '{}' }).then(() => true) });
			await tab.getByRole('button', { name: 'A with changes', exact: true }).click();
			await tab.getByRole('textbox').fill('Darker header');
			const places = async () => {
				const both = [tab.getByRole('button', { name: 'Choose A with changes', exact: true }), tab.getByRole('button', { name: 'Cancel', exact: true })];
				return Promise.all(both.map(async (button) => [(await boxOf(button)).left, await button.evaluate((node) => getComputedStyle(node).opacity)]));
			};
			await retry(async () => expect((await places()).map(([, opacity]) => opacity)).toEqual(['1', '1']));
			const before = await places();
			await tab.getByRole('button', { name: 'Choose A with changes', exact: true }).click();
			await tab.getByText('Your answer may not have arrived.').waitFor();
			await retry(async () => expect(await places()).toEqual(before));
			answer = 410;
			await tab.getByRole('button', { name: 'Try again', exact: true }).click();
			await tab.getByText('This question is closed').waitFor();
			expect([await tab.getByRole('textbox').inputValue(), await tab.locator('.own').isVisible(), await tab.locator('[data-chosen]').count(), await closes(tab)]).toEqual(['Darker header', false, 0, 0]);
		});

		test('an option name of 46 characters leaves its check in sight on a phone, and beside the tabs its row covers none of them', async () => {
			const names = ['A calm belt with eight partners in the middle', 'A calm belt with eight partners at the bottoms'];
			const closed = { question: 'Which mock?', choice: { ...askedOf(options(...names)), closed: true }, picks: [{ user: USER, label: names[1] ?? '', comment: 'Darker' }] };
			const { page: tab } = await open(options(...names), { ...closed, device: 'phone' });
			const chosen = await boxOf(tab.getByRole('tab', { selected: true }));
			expect([await tab.getByRole('tab', { selected: true }).getAttribute('aria-description'), Math.round(chosen.left), Math.round(chosen.right)]).toEqual(['Chosen', 12, 378]);
			expect(await tab.locator('.own').evaluate((own) => own.scrollWidth > own.clientWidth)).toBe(false);
			await context?.close();
			const { page: wide } = await open(options(...names), { ...closed, viewport: PAD });
			const [own, last] = [await boxOf(wide.locator('.own')), await boxOf(wide.getByRole('tab').last())];
			expect([own.top < last.bottom, own.left >= last.right, own.right]).toEqual([true, true, PAD.width - 12]);
		});

		const inkIn = async (tab: Page, clip: { x: number; y: number; width: number; height: number }) => {
			const shot = (await tab.screenshot({ clip })).toString('base64');
			return tab.evaluate(async (shot) => {
				const image = new Image();
				image.src = `data:image/png;base64,${shot}`;
				await image.decode();
				const paint = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d');
				if (!paint) throw new Error('no canvas');
				paint.drawImage(image, 0, 0);
				const tones = paint.getImageData(0, 0, image.width, image.height).data.filter((_, index) => index % 4 === 0);
				return Math.max(...tones) - Math.min(...tones);
			}, shot);
		};

		test.each([
			['paragraphs', 'Which menu?\n\ngypjq groups\n\nOwn list\n\nAreas'],
			['a heading and a list', '# Which menu?\n\n- gypjq groups\n- Own list\n- Areas'],
			['a quote', 'Which menu?\n\n> gypjq groups\n> and more\n\nAreas'],
			['a code block', 'Which menu?\n\n```\ngypjq groups\nOwn list\n```'],
		])('the folded text of %s ends after its whole second line', async (_, question) => {
			const { page: tab } = await open(stacked([2000, 2000]), { question });
			await tab.locator('#ask').waitFor();
			const seen = await tab.evaluate(() => {
				const fold = (document.querySelector('#question .fold') as HTMLElement).getBoundingClientRect();
				const words = document.createTreeWalker(document.querySelector('#question .context') as Node, NodeFilter.SHOW_TEXT);
				const lines: { text: string; x: number; y: number; width: number; height: number; whole: boolean; hidden: boolean }[] = [];
				while (words.nextNode()) {
					const range = document.createRange();
					range.selectNodeContents(words.currentNode);
					for (const { x, y, width, height, top, bottom } of range.getClientRects()) if (width > 0) lines.push({ text: range.toString(), x, y, width, height, whole: bottom <= fold.bottom, hidden: top >= fold.bottom });
				}
				return lines;
			});
			expect(seen.map(({ whole, hidden }) => [whole, hidden])).toEqual(seen.map((_, index) => (index < 2 ? [true, false] : [false, true])));
			const second = seen[1];
			if (!second) throw new Error('second line missing');
			expect(await inkIn(tab, { x: second.x, y: second.y + second.height - 4, width: second.width, height: 3 })).toBeGreaterThan(60);
		});

		test.each([
			['two short paragraphs', '<p>Which menu?</p><p>A or B?</p>'],
			['a summary that hides its details', '<p>Which menu?</p><details><summary>Why now</summary><p>Long</p>reasons</details>'],
		])('a question of %s shows whole without a button', async (_, html) => {
			const answer = { view: { v: 1, tabs: stacked([2000]) }, media: [], expiresAt: Date.now() + 86_400_000, context: { html } };
			const { page: tab } = await open(stacked([2000]), { answer });
			await preview(tab, 0);
			expect(await tab.locator('#question').isVisible()).toBe(true);
			expect(await tab.locator('#ask').isVisible()).toBe(false);
		});

		const WIDE = `| ${'wide | '.repeat(30)}\n| ${'--- | '.repeat(30)}\n| ${'cell | '.repeat(30)}`;
		const scrolled = (scroller: ReturnType<Page['locator']>) => async () => expect(await scroller.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);

		test.each([
			['table', WIDE, '.wide'],
			['code block', `\`\`\`\n${'x'.repeat(300)}\n\`\`\``, 'pre'],
		])('an arrow scrolls a focused wide %s of a Markdown tab to its end, and then changes the tab', async (_, markdown, selector) => {
			const { page: tab } = await open([{ label: 'A', content: { markdown } }, { label: 'B', content: { markdown: 'B' } }], { device: 'phone' });
			const block = tab.locator(`#panels ${selector}`);
			await block.focus();
			await tab.keyboard.press('ArrowRight');
			await retry(scrolled(block));
			await selected(tab, 'A');
			await block.evaluate((node) => void node.scrollTo({ left: node.scrollWidth, behavior: 'instant' }));
			await tab.keyboard.press('ArrowRight');
			await selected(tab, 'B');
		});

		test('an arrow scrolls a focused wide block of a page to its end, and then changes the tab', async () => {
			const { page: tab } = await open([{ label: 'A', content: page('<h1>A</h1><div id="wide" tabindex="0" style="overflow-x: auto"><div style="width: 3000px">Wide</div></div>') }, { label: 'B', content: page('<h1>B</h1>') }], { device: 'phone' });
			const block = (await preview(tab, 0)).locator('#wide');
			await block.focus();
			await tab.keyboard.press('ArrowRight');
			await retry(scrolled(block));
			await drain(tab);
			await selected(tab, 'A');
			await block.evaluate((node) => void node.scrollTo({ left: node.scrollWidth, behavior: 'instant' }));
			await tab.keyboard.press('ArrowRight');
			await selected(tab, 'B');
		});

		test('Escape pressed in the page of a view with one tab closes the question', async () => {
			const { page: tab } = await open(stacked([2000]), { question: LONG });
			const frame = await preview(tab, 0);
			await tab.locator('#ask').click();
			await settle(tab);
			await frame.locator('#button').click();
			await tab.keyboard.press('Escape');
			await tab.waitForFunction(() => document.getElementById('ask')?.getAttribute('aria-expanded') === 'false');
		});

		const drawing = (width: number, height: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#dde"/><circle cx="50%" cy="50%" r="200" fill="#336"/></svg>`)}`;
		const DESKTOP = drawing(2400, 1600);
		const shown = (label: string, more = ''): Tab => ({ label, content: page(`<style>body { margin: 0; } img { display: block; width: 100%; }</style><h1>${label}</h1><img id="shot" alt="Files" src="${DESKTOP}"><div style="height: 2000px"></div>${more}`) });
		const shot = (scope: Frame | Page) => scope.getByRole('button', { name: 'Enlarge picture' });
		const layer = (tab: Page) => tab.locator('#view-large');
		const seen = (tab: Page) =>
			layer(tab).evaluate((layer) => {
				const edges = (outer: Element | null, inner: Element | null) => {
					if (!outer || !inner) throw new Error('layer incomplete');
					const [a, b] = [outer.getBoundingClientRect(), inner.getBoundingClientRect()];
					const part = (from: number, to: number, start: number, size: number) => [Math.max(0, (from - start) / size), Math.min(1, (to - start) / size)].map((edge) => Math.round(edge * 50) / 50);
					return { x: part(b.left, b.right, a.left, a.width), y: part(b.top, b.bottom, a.top, a.height) };
				};
				const [picture, box] = [layer.querySelector('div > img'), layer.querySelector('div')];
				return { part: edges(picture, box), map: edges(layer.querySelector('figure img'), layer.querySelector('i')), width: Math.round(picture?.getBoundingClientRect().width ?? 0) };
			});
		const near = ({ x, y }: { x: number[]; y: number[] }) => ({ x: x.map((edge) => expect.closeTo(edge, 1)), y: y.map((edge) => expect.closeTo(edge, 1)) });
		async function enlarged(tab: Page) {
			await tab.waitForFunction(() => (document.querySelector('#view-large div > img')?.clientWidth ?? 0) > 500);
			await new Promise((resolve) => setTimeout(resolve, 400));
			return seen(tab);
		}
		async function spot(tab: Page, picture: { boundingBox: () => Promise<{ x: number; y: number; width: number; height: number } | null> }, x: number, y = 0.5) {
			const box = await picture.boundingBox();
			if (!box) throw new Error('picture missing');
			return [box.x + box.width * x, box.y + box.height * y] as const;
		}
		const middle = (tab: Page) => spot(tab, layer(tab).locator('> div'), 0.5);
		const closed = (tab: Page) => layer(tab).waitFor({ state: 'detached' });
		const ring = (scope: Frame | Page, selector: string) => scope.locator(selector).evaluate((node) => (document.activeElement === node ? getComputedStyle(node).outlineStyle : 'not focused'));
		const back = (tab: Page) => tab.evaluate(() => Reflect.get(window, 'Telegram').WebApp.BackButton.shown as boolean);

		test('a tap on a desktop picture of a page opens it at the tapped place over the whole view, a map shows the visible part, and a second tap closes it and leaves the page where it was', async () => {
			const { page: tab } = await open([shown('A'), shown('B')], { device: 'phone' });
			const frame = await preview(tab, 0);
			await shot(frame).waitFor();
			await scrollIn(tab, 0, 40);
			await tab.touchscreen.tap(...(await spot(tab, frame.locator('#shot'), 0.7)));
			const { part, map, width } = await enlarged(tab);
			expect(width).toBe(780);
			expect(((part.x[0] ?? 0) + (part.x[1] ?? 0)) / 2).toBeCloseTo(0.7, 1);
			expect((part.x[1] ?? 1) - (part.x[0] ?? 0)).toBeCloseTo(0.5, 1);
			expect(map).toEqual(near(part));
			expect(await layer(tab).boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
			expect(await back(tab)).toBe(true);
			await tab.touchscreen.tap(...(await middle(tab)));
			await closed(tab);
			expect(await back(tab)).toBe(false);
			await settled(tab, 'A');
			expect(await place(tab, 0)).toBe(40);
			await retry(async () => expect(await ring(frame, '#shot')).toBe('none'));
			await tab.keyboard.press('Tab');
			await tab.keyboard.press('Shift+Tab');
			await retry(async () => expect(await ring(frame, '#shot')).toBe('solid'));
		});

		test('the Back button of Telegram, Escape and the round button close the large picture and leave an open question open', async () => {
			const { page: tab } = await open([shown('A'), shown('B')], { device: 'phone', question: LONG });
			const frame = await preview(tab, 0);
			await tab.locator('#ask').click();
			await settle(tab);
			for (const close of [() => tab.evaluate(() => Reflect.get(window, 'Telegram').WebApp.BackButton.taps.forEach((tap: () => void) => tap())), () => tab.keyboard.press('Escape'), () => tab.getByRole('button', { name: 'Close picture' }).click()]) {
				await shot(frame).click();
				await enlarged(tab);
				await close();
				await closed(tab);
				expect(await tab.locator('#ask').getAttribute('aria-expanded')).toBe('true');
			}
		});

		test('Enter and Space on a picture open it, arrows move it and keep the tab, and Escape puts the focus and its ring back on the picture', async () => {
			const { page: tab } = await open([shown('A'), shown('B')], { device: 'phone' });
			const frame = await preview(tab, 0);
			await frame.getByRole('button', { name: 'Enlarge picture: Files' }).waitFor();
			await frame.locator('h1').click();
			await tab.keyboard.press('Tab');
			expect(await ring(frame, '#shot')).toBe('solid');
			await tab.keyboard.press('Enter');
			const before = await enlarged(tab);
			for (let press = 0; press < 30; press++) await tab.keyboard.press('ArrowRight');
			await retry(async () => expect((await seen(tab)).part.x[1]).toBe(1));
			expect(before.part.x[1]).toBeLessThan(0.9);
			for (let press = 0; press < 3; press++) await tab.keyboard.press('ArrowRight');
			await tab.keyboard.press('Escape');
			await closed(tab);
			await settled(tab, 'A');
			await retry(async () => expect(await ring(frame, '#shot')).toBe('solid'));
			await tab.keyboard.press('Space');
			await enlarged(tab);
			expect(await place(tab, 0)).toBe(0);
		});

		test('a mouse drag moves the large picture and keeps it open, also back to its start, a wheel moves it sideways, and a click closes it', async () => {
			const { page: tab } = await open([shown('A'), shown('B')]);
			await tab.setViewportSize({ width: 420, height: 720 });
			const frame = await preview(tab, 0);
			await shot(frame).waitFor();
			await tab.mouse.click(...(await spot(tab, frame.locator('#shot'), 0.5)));
			const before = await enlarged(tab);
			const [x, y] = await middle(tab);
			await tab.mouse.move(x, y);
			await tab.mouse.down();
			await tab.mouse.move(x - 120, y, { steps: 4 });
			await retry(async () => {
				const moved = await seen(tab);
				expect(moved.part.x[0]).toBeGreaterThan((before.part.x[0] ?? 0) + 0.05);
				expect(moved.map).toEqual(near(moved.part));
			});
			await tab.mouse.move(x, y, { steps: 4 });
			await tab.mouse.up();
			await retry(async () => expect(await seen(tab)).toEqual(before));
			await tab.mouse.wheel(0, 2000);
			await retry(async () => expect((await seen(tab)).part.x[1]).toBe(1));
			await tab.mouse.click(x, y);
			await closed(tab);
		});

		test.if(engine === chromium)('one finger moves the large picture and two zoom it around their middle, both keep it open, and the second tap of a double tap keeps it open', async () => {
			const { page: tab } = await open([shown('A'), shown('B')], { device: 'phone' });
			const frame = await preview(tab, 0);
			await shot(frame).waitFor();
			const input = await tab.context().newCDPSession(tab);
			const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: [number, number][]) => input.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
			const at = await spot(tab, frame.locator('#shot'), 0.5);
			await tab.touchscreen.tap(...at);
			await layer(tab).waitFor();
			await tab.evaluate(() => document.querySelector<HTMLElement>('#view-large > div')?.click());
			const before = await enlarged(tab);
			const [x, y] = await middle(tab);
			await touch('touchStart', [x, y]);
			for (let step = 1; step <= 6; step++) await touch('touchMove', [x - 20 * step, y]);
			await touch('touchEnd');
			await retry(async () => expect((await seen(tab)).part.x[0]).toBeGreaterThan((before.part.x[0] ?? 0) + 0.05));
			await touch('touchStart', [x, y]);
			for (const step of [30, 60, 30, 0]) await touch('touchMove', [x, y + step]);
			await touch('touchEnd');
			await drain(tab);
			await new Promise((resolve) => setTimeout(resolve, 400));
			const start = await seen(tab);
			await touch('touchStart', [x - 40, y], [x + 40, y]);
			for (let step = 1; step <= 4; step++) await touch('touchMove', [x - 40 - 5 * step, y], [x + 40 + 5 * step, y]);
			await touch('touchEnd');
			const closer = await seen(tab);
			expect(closer.width / start.width).toBeCloseTo(1.5, 1);
			const centre = ({ part }: typeof closer) => ((part.x[0] ?? 0) + (part.x[1] ?? 0)) / 2;
			expect(Math.abs(centre(closer) - centre(start))).toBeLessThan(0.03);
			expect(closer.map).toEqual(near(closer.part));
			await touch('touchStart', [x - 120, y], [x + 120, y]);
			for (const step of [90, 60, 30]) await touch('touchMove', [x - step, y], [x + step, y]);
			await touch('touchEnd');
			expect(await seen(tab)).toMatchObject({ width: 390, part: { x: [0, 1], y: [0, 1] } });
			await tab.touchscreen.tap(x, y);
			await closed(tab);
		});

		test('a click that the browser sends after a finger moved and came back, or after two fingers, keeps the large picture open', async () => {
			const { page: tab } = await open([shown('A')], { device: 'phone' });
			const frame = await preview(tab, 0);
			await shot(frame).waitFor();
			await tab.touchscreen.tap(...(await spot(tab, frame.locator('#shot'), 0.5)));
			await enlarged(tab);
			const sent = (...events: [type: string, y: number, isPrimary: boolean][]) =>
				tab.evaluate((events) => {
					const box = document.querySelector('#view-large > div');
					for (const [type, clientY, isPrimary] of events) box?.dispatchEvent(new PointerEvent(type, { clientX: 200, clientY, isPrimary, pointerType: 'touch', buttons: 1, bubbles: true }));
					(box as HTMLElement).click();
				}, events);
			await sent(['pointerdown', 300, true], ['pointermove', 340, true], ['pointermove', 301, true]);
			await sent(['pointerdown', 300, true], ['pointercancel', 300, true]);
			await sent(['pointerdown', 300, true], ['pointerdown', 400, false]);
			await drain(tab);
			expect(await layer(tab).count()).toBe(1);
			await sent(['pointerdown', 300, true], ['pointermove', 304, true]);
			await closed(tab);
		});

		test('a tap in the outer quarter of a picture changes the tab and opens nothing, and in a view of one tab it opens the picture there', async () => {
			const { page: tab } = await open([shown('A'), shown('B')], { device: 'phone' });
			const frame = await preview(tab, 0);
			await shot(frame).waitFor();
			const edge = await spot(tab, frame.locator('#shot'), 0.9);
			for (const label of ['B', 'A', 'B', 'A', 'B']) {
				await tab.touchscreen.tap(...edge);
				await settled(tab, label);
				expect(await layer(tab).count()).toBe(0);
			}
			await new Promise((resolve) => setTimeout(resolve, 600));
			const ask = (index: number) => preview(tab, index).then((frame) => frame.evaluate((src) => parent.postMessage({ type: 'view-picture', src, alt: '', x: 0.5, y: 0.5, width: 300 }, '*'), DESKTOP));
			await ask(0);
			await drain(tab);
			expect(await layer(tab).count()).toBe(0);
			await ask(1);
			await enlarged(tab);
			await context?.close();
			const { page: single } = await open([shown('A')], { device: 'phone' });
			const only = await preview(single, 0);
			await shot(only).waitFor();
			await single.touchscreen.tap(...(await spot(single, only.locator('#shot'), 0.9)));
			expect((await enlarged(single)).part.x[1]).toBe(1);
		});

		test('a desktop picture of a gallery and of a Markdown tab opens on a tap anywhere on it, at the tapped place, and hands the focus back', async () => {
			const { page: tab } = await open(
				[
					{ label: 'Shots', content: { gallery: [{ media: 0, type: 'image/png', caption: 'Files' }] } },
					{ label: 'Notes', content: { markdown: '![Files](b.png)\n\n| A |\n| --- |\n| text |', media: { 'b.png': 0 } } },
				],
				{ device: 'phone', media: [PNG] },
			);
			await tab.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.panel img')].length === 2);
			await tab.locator('.panel img').evaluateAll((images, source) => images.forEach((image) => ((image as HTMLImageElement).src = source)), DESKTOP);
			for (const [index, name] of ['Shots', 'Notes'].entries()) {
				await tab.getByRole('tab', { name }).click();
				await settled(tab, name);
				const panel = tab.locator(`#panels > section:nth-child(${index + 1})`);
				await panel.getByRole('button', { name: 'Enlarge picture: Files' }).click();
				await enlarged(tab);
				await tab.keyboard.press('Escape');
				await closed(tab);
				await tab.touchscreen.tap(...(await spot(tab, panel.locator('img'), 0.9)));
				expect((await enlarged(tab)).part.x[1]).toBe(1);
				await tab.touchscreen.tap(...(await middle(tab)));
				await closed(tab);
				await retry(async () => expect(await ring(tab, `#panels > section:nth-child(${index + 1}) img`)).toBe('none'));
				await settled(tab, name);
			}
		});

		test('a picture in a link or a control, one at its full size, a phone screenshot and a small picture are no buttons, and a tap on them opens nothing', async () => {
			const held = [`<a href="#top"><img src="${DESKTOP}"></a>`, `<button style="width: 100%"><img src="${DESKTOP}"></button>`, `<div role="button"><img src="${DESKTOP}"></div>`, `<div style="cursor: pointer"><img src="${DESKTOP}"></div>`, `<img style="width: 1000px" src="${drawing(1000, 400)}">`, `<img src="${drawing(1170, 2532)}">`, `<img src="${drawing(800, 400)}">`, `<img style="width: 48px" src="${DESKTOP}">`, `<img tabindex="0" src="${DESKTOP}">`];
			const { page: tab } = await open([{ label: 'A', content: page(`<style>img { display: block; width: 300px; }</style><h1>A</h1>${held.join('')}<img id="last" alt="Last" src="${DESKTOP}">`) }]);
			const frame = await preview(tab, 0);
			await shot(frame).waitFor();
			expect(await shot(frame).count()).toBe(1);
			for (let index = 0; index < held.length; index++) {
				await frame.locator('img').nth(index).click({ position: { x: 20, y: 10 } });
				await drain(tab);
				expect(await layer(tab).count(), held[index]?.slice(0, 40)).toBe(0);
			}
			await frame.locator('#last').click({ position: { x: 20, y: 10 } });
			await enlarged(tab);
		});

		test('a picture opens at twice its width in the tab, past 1000 px a quarter larger, whole where the window has room for it, and never above its own size', async () => {
			const cases = [[400, 2400, 2400, 800], [700, 2400, 2400, 1000], [1040, 2400, 2400, 1300], [1040, 1200, 1200, 1200], [300, 2400, 400, 1400], [300, 1200, 400, 1200]] as const;
			const { page: tab } = await open([{ label: 'A', content: page(`<h1>A</h1>${cases.map(([width, natural, height]) => `<img style="display: block; width: ${width}px" src="${drawing(natural, height)}">`).join('')}`) }]);
			await tab.setViewportSize({ width: 1400, height: 800 });
			const frame = await preview(tab, 0);
			for (const [index, [width, natural, , large]] of cases.entries()) {
				await shot(frame).nth(index).click();
				expect((await enlarged(tab)).width, `${width} of ${natural}`).toBe(large);
				await tab.keyboard.press('Escape');
				await closed(tab);
			}
		});

		test('a picture opens under a frame that its own box draws over it and stays closed under a panel, the page keeps its boxes, and at its full size the picture gets its own role and name back', async () => {
			const { page: tab } = await open([{ label: 'A', content: page(`<style>body { margin: 0; } figure { position: relative; margin: 0; } figure::after { content: ''; position: absolute; inset: 0; } img { display: block; width: 100%; } img + p { color: rgb(1, 2, 3); }</style><h1>A</h1><figure><img id="shot" role="img" aria-label="Plan" src="${drawing(1200, 600)}"><p>Text</p></figure><div id="cover" hidden style="position: fixed; inset: 0"></div>`) }], { device: 'phone' });
			const frame = await preview(tab, 0);
			await frame.getByRole('button', { name: 'Enlarge picture: Plan', exact: true }).waitFor();
			expect(await frame.evaluate(() => [document.body.children.length, document.images[0]?.parentElement?.children.length, document.images[0]?.getAttribute('style'), getComputedStyle(document.images[0] as Element).cursor])).toEqual([3, 2, null, 'zoom-in']);
			const corner = await spot(tab, frame.locator('#shot'), 0.95, 0.92);
			await frame.locator('#cover').evaluate((cover) => cover.removeAttribute('hidden'));
			await tab.touchscreen.tap(...corner);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(await layer(tab).count()).toBe(0);
			await frame.locator('#cover').evaluate((cover) => cover.setAttribute('hidden', ''));
			await tab.touchscreen.tap(...corner);
			await enlarged(tab);
			await tab.keyboard.press('Escape');
			await closed(tab);
			await tab.setViewportSize({ width: 1300, height: 800 });
			await frame.getByRole('img', { name: 'Plan', exact: true }).waitFor();
			expect(await frame.locator('#shot').getAttribute('tabindex')).toBeNull();
		});

		test('a script page opens its picture on a tap, and by itself neither at the start, after a tap on its pill, from a hidden tab nor with another kind of address', async () => {
			const asks = (src: string) => `parent.postMessage({ type: 'view-picture', src: '${src}', alt: '', x: 0.5, y: 0.5, width: 300 }, '*')`;
			const board = (name: string) => `<style>body { margin: 0; } img { display: block; width: 100%; }</style><h1>${name}</h1><img id="shot" src="${DESKTOP}"><img id="own" src="${DESKTOP}" onclick="event.preventDefault()"><button id="http" onclick="${asks('http://elsewhere.example/dot.png')}">http</button><button id="html" onclick="${asks('data:text/html,x')}">html</button><script>addEventListener('message', function (event) { if (event.data.type === 'view-shown') setTimeout(function () { ${asks(DESKTOP)}; document.body.dataset.asked = event.data.shown; }, 50); }); setInterval(function () { if (document.body.dataset.asked === 'false') ${asks(DESKTOP)}; }, 50);</script>`;
			const { page: tab } = await open(['A', 'B'].map((label) => ({ label, content: { page: board(label), script: true } })), { device: 'phone' });
			const [first, second] = [await preview(tab, 0), await preview(tab, 1)];
			await first.locator('body[data-asked="true"]').waitFor();
			await drain(tab);
			expect(await layer(tab).count()).toBe(0);
			await tab.getByRole('tab', { name: 'B', exact: true }).click();
			await second.locator('body[data-asked="true"]').waitFor();
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(await layer(tab).count()).toBe(0);
			for (const id of ['http', 'html', 'own']) {
				await second.locator(`#${id}`).click();
				await new Promise((resolve) => setTimeout(resolve, 200));
				expect(await layer(tab).count(), id).toBe(0);
			}
			await tab.touchscreen.tap(...(await spot(tab, second.locator('#shot'), 0.5)));
			await enlarged(tab);
		});

		test('a turned phone keeps the place of the large picture, and a picture that does not load says so', async () => {
			let down = false;
			const { page: tab } = await open([shown('A')], { device: 'phone', media: [PNG], serve: async (url, route) => down && url.pathname.startsWith('/m/') && route.abort().then(() => true) });
			const frame = await preview(tab, 0);
			await shot(frame).waitFor();
			await tab.touchscreen.tap(...(await spot(tab, frame.locator('#shot'), 0.7)));
			await enlarged(tab);
			await tab.setViewportSize({ width: 844, height: 390 });
			await retry(async () => {
				const { part, map } = await seen(tab);
				expect(part.x).toEqual([expect.closeTo(0.2, 1), 1]);
				expect(map).toEqual(near(part));
			});
			await tab.keyboard.press('Escape');
			await closed(tab);
			down = true;
			await frame.evaluate((src) => parent.postMessage({ type: 'view-picture', src, alt: '', x: 0.5, y: 0.5, width: 300 }, '*'), `${ORIGIN}/m/gone`);
			await layer(tab).getByText('This image or video could not load.').waitFor();
			await tab.getByRole('button', { name: 'Close picture' }).click();
			await closed(tab);
		});

		test('a page runs the bridge alone: inline scripts, handlers, script links, nested content and an allowed host stay blocked, and the page reaches no launch data', async () => {
			const hostile = [
				'<h1>A</h1><p id="plain" style="display: block; height: 40px">Text</p>',
				"<script>document.documentElement.dataset.inline = 'ran';</script>",
				'<script src="https://telegram.org/probe.js"></script>',
				`<img src="data:," onerror="document.documentElement.dataset.handler = 'ran'">`,
				`<a id="script-link" href="javascript:document.documentElement.dataset.link = 'ran'">Link</a>`,
				`<iframe id="nested" srcdoc="<script>document.documentElement.dataset.nested = 'ran';</script><p>inner</p>"></iframe>`,
			].join('');
			const answer = { view: { v: 1, tabs: [{ label: 'A', content: { page: hostile } }, { label: 'B', content: { page: '<h1>B</h1>' } }] }, media: [], expiresAt: Date.now() + 86_400_000 };
			const { page: tab } = await open(stacked([100, 100]), { answer });
			const frame = await preview(tab, 0);
			await tapPage(tab, 0.9, 'plain', false);
			await selected(tab, 'B');
			await tab.keyboard.press('ArrowLeft');
			await settled(tab, 'A');
			await frame.locator('#script-link').click();
			await new Promise((resolve) => setTimeout(resolve, 300));
			const nested = frame.childFrames()[0];
			expect(await nested?.evaluate(() => document.documentElement.dataset.nested ?? 'blocked')).toBe('blocked');
			expect(await frame.evaluate(() => ({ ...document.documentElement.dataset }))).toEqual({});
			const reach = await frame.evaluate(() => {
				const attempt = (read: () => unknown) => {
					try {
						return String(read() ?? 'absent');
					} catch {
						return 'blocked';
					}
				};
				return {
					own: attempt(() => sessionStorage.getItem('__telegram__initParams')),
					parent: attempt(() => parent.sessionStorage.getItem('__telegram__initParams')),
					dom: attempt(() => parent.document.title),
					telegram: attempt(() => Reflect.get(parent, 'Telegram')),
					base: document.baseURI.includes('tgWebAppData') ? 'launch data' : 'clean',
				};
			});
			expect(reach).toEqual({ own: 'blocked', parent: 'blocked', dom: 'blocked', telegram: 'blocked', base: 'clean' });
		});
	});
