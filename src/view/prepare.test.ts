import { expect, jest, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MEDIA } from './fixtures.ts';
import { type ContentInput, prepareView } from './prepare.ts';
import { sniff } from './stored.ts';

type Answer = (request: Request, init: { signal: AbortSignal }) => Response | Promise<Response>;

const SITE = 'https://img.example';
const LIMIT = 25 * 1024 * 1024;
const GIF = Uint8Array.from([...new TextEncoder().encode('GIF89a'), 1, 0, 1, 0]);
const WEBP = Uint8Array.from([...new TextEncoder().encode('RIFF'), 4, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8 ')]);
const AVIF = Uint8Array.from([0, 0, 0, 24, ...new TextEncoder().encode('ftypavif'), 0, 0, 0, 0]);

const typed = (type: string, body: Uint8Array<ArrayBuffer> | string = 'x', status = 200): Answer => () => new Response(body, { status, headers: { 'Content-Type': type } });
const moved = (to: string): Answer => () => new Response(null, { status: 302, headers: { Location: to, 'Set-Cookie': 'session=1' } });

function site(answers: Record<string, Answer>) {
	const requests: Request[] = [];
	const put = (tabs: Record<string, ContentInput>, options: { script?: boolean } = {}) =>
		prepareView(
			{ tabs: Object.entries(tabs).map(([label, content]) => ({ label, content })) },
			{
				roots: [],
				...options,
				fetch: async (request, init) => {
					requests.push(request);
					const answer = answers[request.url.replace(SITE, '')];
					if (!answer) throw new TypeError('fetch failed', { cause: new Error(`getaddrinfo ENOTFOUND ${request.url}`) });
					return answer(request, init);
				},
			},
		);
	return { put, urls: () => requests.map((request) => request.url), requests };
}

async function reasonOf(result: ReturnType<typeof prepareView>): Promise<string> {
	const ready = await result;
	if (ready.kind === 'ok') throw new Error('the view was accepted');
	expect(ready.code).toBe('shape');
	return ready.reason;
}

test('images and videos of other sites become media of the view, and the same address is downloaded once', async () => {
	const { put, urls } = site({ '/a.png': typed('image/png', MEDIA.png), '/b?w=1&h=2': typed('application/octet-stream', MEDIA.jpeg), '/c.webp': typed('image/webp', WEBP), '/d.gif': typed('image/gif', GIF), '/e.mp4': typed('video/mp4', MEDIA.mp4) });
	const markdown = `![a](${SITE}/a.png) ![b](${SITE}/b?w=1&h=2)`;
	const page = `<IMG SRC='${SITE}/a.png'><img src=${SITE}/b?w=1&amp;h=2><video poster="${SITE}/c.webp"><source src="${SITE}/e.mp4#t=2"></video><picture><source src="${SITE}/d.gif"></picture>`;
	const ready = await put({ Notes: { markdown }, Mock: { page } });
	if (ready.kind !== 'ok') throw new Error(ready.reason);
	const { view, media } = ready.prepared;
	const at = (type: string) => media.findIndex((item) => item.type === type);
	expect(media.map(({ type, bytes }) => [type, bytes.length]).sort()).toEqual([
		['image/gif', GIF.length],
		['image/jpeg', MEDIA.jpeg.length],
		['image/png', MEDIA.png.length],
		['image/webp', WEBP.length],
		['video/mp4', MEDIA.mp4.length],
	]);
	expect(Buffer.from(media[at('image/png')]?.bytes ?? []).equals(MEDIA.png)).toBe(true);
	expect(view.tabs.map((tab) => tab.content)).toEqual([
		{ markdown, media: { [`${SITE}/a.png`]: at('image/png'), [`${SITE}/b?w=1&h=2`]: at('image/jpeg') } },
		{ page: `<IMG SRC='media:${at('image/png')}'><img src=media:${at('image/jpeg')}><video poster="media:${at('image/webp')}"><source src="media:${at('video/mp4')}"></video><picture><source src="media:${at('image/gif')}"></picture>` },
	]);
	expect(urls().sort()).toEqual(['/a.png', '/b?w=1&h=2', '/c.webp', '/d.gif', '/e.mp4'].map((path) => `${SITE}${path}`));
});

test('an address that does not load refuses the view, and the message names the tab, the address, the reason and the way out', async () => {
	const { put } = site({ '/login': typed('text/html', '<h1>Sign in</h1>'), '/fake.png': typed('image/png', 'no png'), '/404.png': typed('image/png', MEDIA.png, 404), '/500.png': typed('image/png', MEDIA.png, 500) });
	const cases = [
		['/404.png', 'HTTP 404'],
		['/500.png', 'HTTP 500'],
		['/nowhere.png', 'ENOTFOUND'],
		['/login', 'text/html'],
		['/fake.png', 'no image'],
	];
	for (const [path, why] of cases) {
		for (const content of [{ markdown: `![x](${SITE}${path})` }, { page: `<img src="${SITE}${path}">` }]) {
			const reason = await reasonOf(put({ Plan: content }));
			for (const part of ['"Plan"', `${SITE}${path}`, why, 'Fix the address', 'save the file next to the page']) expect(reason).toContain(part ?? '');
		}
	}
});

test('an address whose answer or body never ends refuses the view at a deadline', async () => {
	const aborted: Answer = (_, { signal }) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
	const { put, urls } = site({ '/silent.png': aborted, '/slow.png': (request, init) => new Response(new ReadableStream({ start: (controller) => controller.enqueue(MEDIA.png), pull: async () => void (await aborted(request, init)) })) });
	for (const path of ['/silent.png', '/slow.png']) {
		jest.useFakeTimers();
		try {
			const result = put({ Plan: { page: `<img src="${SITE}${path}">` } });
			for (let turn = 0; turn < 50 && !urls().includes(`${SITE}${path}`); turn++) await Promise.resolve();
			for (let turn = 0; turn < 50; turn++) await Promise.resolve();
			jest.advanceTimersByTime(120_000);
			expect(await reasonOf(result)).toMatch(/did not load within \d+ s/);
		} finally {
			jest.useRealTimers();
		}
	}
});

test('an image of a type no view stores, and one above the size limit, stay links and are read no further than the limit', async () => {
	let sent = 0;
	const endless = (head: Uint8Array, headers: Record<string, string>): Answer => () => {
		sent = 0;
		return new Response(
			new ReadableStream<Uint8Array>({
				pull(controller) {
					const chunk = new Uint8Array(1024 * 1024);
					if (sent === 0) chunk.set(head);
					sent += chunk.length;
					controller.enqueue(chunk);
				},
			}),
			{ headers },
		);
	};
	const exact = new Uint8Array(LIMIT);
	exact.set(MEDIA.png);
	const { put } = site({
		'/logo.svg': typed('image/svg+xml; charset=utf-8', '<svg/>'),
		'/photo.avif': typed('image/avif', AVIF),
		'/clip.webm': typed('video/webm', 'webm'),
		'/huge.png': endless(MEDIA.png, { 'Content-Type': 'image/png' }),
		'/told.mp4': endless(MEDIA.mp4, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(LIMIT + 1) }),
		'/exact.png': typed('image/png', exact),
	});
	for (const [path, most] of [['/logo.svg#icon', 0], ['/photo.avif', 0], ['/clip.webm', 0], ['/huge.png', LIMIT], ['/told.mp4', LIMIT / 5]] as const) {
		sent = 0;
		const markdown = `![x](${SITE}${path})`;
		const page = `<img src="${SITE}${path}">`;
		const ready = await put({ Notes: { markdown }, Mock: { page } });
		expect(ready, path).toMatchObject({ kind: 'ok', files: [], prepared: { media: [] } });
		if (ready.kind === 'ok') expect(ready.prepared.view.tabs.map((tab) => tab.content)).toEqual([{ markdown }, { page }]);
		expect(sent, path).toBeLessThanOrEqual(most + 3 * 1024 * 1024);
	}
	expect(await put({ Mock: { page: `<img src="${SITE}/exact.png">` } })).toMatchObject({ kind: 'ok', prepared: { media: [{ type: 'image/png' }] } });
});

test('every other address stays as written and is not requested', async () => {
	const { put, urls } = site({});
	const page = [
		`<link rel="stylesheet" href="${SITE}/a.css"><script src="${SITE}/a.js"></script><iframe src="${SITE}/frame"></iframe>`,
		`<audio src="${SITE}/a.mp3"><source src="${SITE}/b.mp3"></audio><embed src="${SITE}/c.png"><video><track src="${SITE}/a.vtt"></video>`,
		`<img srcset="${SITE}/a.png 1x, ${SITE}/b.png 2x"><picture><source srcset="${SITE}/c.png"></picture><video></video><source src="${SITE}/stray.mp4">`,
		'<img src="data:image/png;base64,AA=="><img src="http://img.example/a.png"><img src="//img.example/a.png">',
		`<script>board = '<video><img src="${SITE}/drawn.png">';</script><a href="${SITE}/a.png">open</a><!-- <img src="${SITE}/old.png"> -->`,
	].join('\n');
	const markdown = `![a](http://img.example/a.png) [b](${SITE}/b.png) \`![c](${SITE}/c.png)\``;
	const ready = await put({ Board: { page }, Notes: { markdown } }, { script: true });
	expect(ready).toMatchObject({ kind: 'ok', files: [] });
	if (ready.kind === 'ok') expect(ready.prepared.view.tabs.map((tab) => tab.content)).toEqual([{ page, script: true }, { markdown }]);
	expect(urls()).toEqual([]);
});

test('downloads overlap, and a page of 30 images opens only a few connections at once', async () => {
	let open = 0;
	let most = 0;
	const paths = Array.from({ length: 30 }, (_, index) => `/${index}.png`);
	const slow: Answer = async () => {
		most = Math.max(most, ++open);
		await Bun.sleep(1);
		open--;
		return new Response(MEDIA.png);
	};
	const { put } = site(Object.fromEntries(paths.map((path) => [path, slow])));
	const ready = await put({ Mock: { page: paths.map((path) => `<img src="${SITE}${path}">`).join('') } });
	expect(ready.kind === 'ok' && ready.files.map((file) => file.path)).toEqual(paths.map((path) => `${SITE}${path}`));
	expect(most).toBeGreaterThan(1);
	expect(most).toBeLessThan(10);
});

test('a redirect is followed to https alone, and no request carries a cookie or a login', async () => {
	const { put, urls, requests } = site({
		'/old.png': moved('/new.png'),
		'/new.png': moved('https://cdn.example/new.png'),
		'https://cdn.example/new.png': typed('image/png', MEDIA.png),
		'/down.png': moved('http://img.example/new.png'),
		'/loop.png': moved('/loop.png'),
		'/in.png': moved('https://user:pass@img.example/new.png'),
		'https://user:pass@img.example/new.png': typed('image/png', MEDIA.png),
	});
	expect(await put({ Mock: { page: `<img src="${SITE}/old.png">` } })).toMatchObject({ kind: 'ok', files: [{ path: `${SITE}/old.png`, bytes: MEDIA.png.length }] });
	expect(urls()).toEqual([`${SITE}/old.png`, `${SITE}/new.png`, 'https://cdn.example/new.png']);
	expect(await reasonOf(put({ Mock: { page: `<img src="${SITE}/down.png">` } }))).toContain('http:');
	expect(await reasonOf(put({ Mock: { page: `<img src="${SITE}/loop.png">` } }))).toContain('redirects more than');
	for (const address of [`${SITE}/in.png`, 'https://user:pass@img.example/new.png']) expect(await reasonOf(put({ Mock: { page: `<img src="${address}">` } }))).toContain('login');
	expect(urls().filter((url) => !url.startsWith('https://') || url.includes('pass'))).toEqual([]);
	expect(requests.flatMap((request) => ['Cookie', 'Authorization'].filter((name) => request.headers.has(name)))).toEqual([]);
	expect(requests.every((request) => request.redirect === 'manual')).toBe(true);
});

const PHONES = {
	'390 x 844 PNG': 'iVBORw0KGgoAAAANSUhEUgAAAYYAAANMCAIAAADXDp1J',
	'390 x 844 GIF': 'R0lGODdhhgFMA4AA',
	'390 x 844 JPEG': '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCANMAYYDASIAAhEBAxEB/8QA',
	'780 x 1688 WebP': 'UklGRngJAABXRUJQVlA4IGwJAAAQGwGdASoMA5gG',
	'780 x 1688 lossless WebP': 'UklGRlwAAABXRUJQVlA4TE8AAAAvC8OlAQdQilKUov8BAUnS//9hRP8z/vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//znP//5z3/+85///Oc///nP/60AAA==',
	'1170 x 2532 extended WebP': 'UklGRloVAABXRUJQVlA4WAoAAAAIAAAAkQQA4wkA',
};
const DESKTOP = 'UklGRloAAABXRUJQVlA4TE0AAAAvn8XgAAdQilKUov8BAUnS//9kRP8z/vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//znP//5z3/+85///Oc///l/PQA=';
const LONG_DESKTOP = 'iVBORw0KGgoAAAANSUhEUgAABaAAAAu4CAIAAACYeIg0';
const picture = (base64: string) => {
	const bytes = Uint8Array.from(Buffer.from(base64, 'base64'));
	return { bytes, src: `data:${sniff(bytes)};base64,${base64}` };
};
const pageOf = (...pictures: string[]) => ({ page: pictures.map((base64) => `<figure><img alt="" src="${picture(base64).src}"></figure>`).join('') });

test.each(Object.entries(PHONES))('a page with a phone picture of %s before a desktop picture is refused, and the other order goes up', async (name, phone) => {
	const { put } = site({});
	for (const desktop of [DESKTOP, LONG_DESKTOP]) {
		const reason = await reasonOf(put({ A: pageOf(desktop, phone), B: pageOf(phone, desktop) }));
		expect(reason).toStartWith('tab "B": ');
		expect(reason).toContain(name.split(' ').slice(0, 3).join(' '));
		expect(reason).toEndWith('Put the desktop pictures first and the phone pictures after them');
		expect((await put({ A: pageOf(desktop, phone, desktop, phone), B: pageOf(phone, phone), C: pageOf(desktop) })).kind).toBe('ok');
	}
});

test('a gallery and a Markdown document with a phone picture first are refused too', async () => {
	const answers = { '/phone.webp': typed('image/webp', picture(PHONES['780 x 1688 WebP']).bytes), '/desktop.webp': typed('image/webp', picture(DESKTOP).bytes) };
	const document = (...names: string[]) => ({ markdown: names.map((name) => `![](${SITE}/${name}.webp)`).join('\n\n') });
	expect(await reasonOf(site(answers).put({ Doc: document('phone', 'desktop') }))).toStartWith('tab "Doc": a phone picture (780 x 1688)');
	expect((await site(answers).put({ Doc: document('desktop', 'phone') })).kind).toBe('ok');

	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'order-')));
	try {
		const save = (name: string, base64: string) => {
			const path = join(dir, name);
			writeFileSync(path, picture(base64).bytes);
			return { path };
		};
		const [phone, desktop] = [save('phone.webp', PHONES['780 x 1688 WebP']), save('desktop.webp', DESKTOP)];
		const gallery = (...items: { path: string }[]) => prepareView({ tabs: [{ label: 'Shots', content: { gallery: items } }] }, { roots: [dir] });
		expect(await reasonOf(gallery(phone, desktop))).toStartWith('tab "Shots": a phone picture (780 x 1688)');
		expect((await gallery(desktop, phone)).kind).toBe('ok');
	} finally {
		rmSync(dir, { recursive: true });
	}
});
