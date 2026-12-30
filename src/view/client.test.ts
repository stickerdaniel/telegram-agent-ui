import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeViews, setup } from '../chat/harness.ts';
import { choice, message, yesNo } from '../core/builders.ts';
import { isRecord, isString } from '../core/check.ts';
import type { Outcome, Sent, ViewClient } from '../core/types.ts';
import { ORIGIN, tap } from '../fixtures.ts';
import { viewClient } from './client.ts';
import { BOT, launchKey, MEDIA, MEDIA_KEY, memoryStorage, UPLOAD_KEY, USER } from './fixtures.ts';
import { createViewHandler } from './handler.ts';
import { prepareView } from './prepare.ts';

const { hex, launch } = await launchKey();
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function host(storage: Parameters<typeof memoryStorage>[0] = {}) {
	const memory = memoryStorage(storage);
	const handle = createViewHandler({ storage: memory.storage, botId: BOT, allowedUsers: [USER], uploadKey: UPLOAD_KEY, mediaKey: MEDIA_KEY, publicKey: hex });
	const failing: ((request: Request) => boolean)[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch(request) {
			const index = failing.findIndex((match) => match(request));
			if (index !== -1) {
				failing.splice(index, 1);
				return new Response('{"error":"the host is down"}', { status: 503 });
			}
			return handle(request);
		},
	});
	cleanups.push(() => server.stop(true));
	const origin = `http://127.0.0.1:${server.port}`;
	return {
		...memory,
		origin,
		client: (lateWindow?: number) => viewClient({ origin, uploadKey: UPLOAD_KEY, ...(lateWindow !== undefined ? { lateWindow } : {}) }),
		fail(match: (request: Request) => boolean) {
			failing.push(match);
		},
		async open(id: string, ref?: string): Promise<Opened> {
			const response = await fetch(`${origin}/api/view?v=${id}${ref !== undefined ? `&q=${ref}` : ''}`, { headers: { Authorization: `tma ${await launch()}` } });
			const json: unknown = response.ok ? await response.json() : {};
			const media = isRecord(json) && Array.isArray(json.media) ? json.media.filter(isString) : [];
			return { status: response.status, view: isRecord(json) ? json.view : undefined, context: isRecord(json) ? json.context : undefined, media };
		},
	};
}

type Opened = { status: number; view: unknown; context: unknown; media: string[] };

const path = (request: Request) => new URL(request.url).pathname;
const labelsOf = (opened: Opened) => (isRecord(opened.view) && Array.isArray(opened.view.tabs) ? opened.view.tabs.map((tab: unknown) => (isRecord(tab) ? tab.label : undefined)) : []);

function project() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'tau-view-')));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	const dir = join(root, 'project');
	mkdirSync(join(dir, 'shots'), { recursive: true });
	writeFileSync(join(dir, 'shots', 'a.png'), MEDIA.png);
	writeFileSync(join(dir, 'shots', 'b.jpg'), MEDIA.jpeg);
	writeFileSync(join(root, 'outside.md'), 'OUTSIDE_SENTINEL');
	writeFileSync(join(root, 'outside.png'), MEDIA.png);
	const file = (name: string, text: string) => {
		writeFileSync(join(dir, name), text);
		return join(dir, name);
	};
	return { root, dir, file, roots: [dir] };
}

async function prepared(input: Parameters<typeof prepareView>[0], roots: string[]) {
	const ready = await prepareView(input, { roots });
	if (ready.kind !== 'ok') throw new Error(`refused: ${ready.reason}`);
	return ready;
}

async function published(client: ViewClient, ready: Awaited<ReturnType<typeof prepared>>, id?: string) {
	const put = await client.put(ready.prepared, id !== undefined ? { id } : {});
	if (put.kind !== 'ok') throw new Error(`not published: ${JSON.stringify(put)}`);
	return put;
}

function sentOf(outcome: Outcome): Sent {
	if (outcome.kind !== 'ok' || !outcome.sent) throw new Error(`no sent in ${JSON.stringify(outcome)}`);
	return outcome.sent;
}

test('prepareView reads the tabs, uploads each local image once, maps Markdown images, and rewrites a page', async () => {
	const at = project();
	const markdown = '# Notes\n\n![a](shots/a.png) ![again](./shots/a.png) ![remote](http://example.com/x.png)';
	const notes = at.file('notes.md', markdown);
	const page = at.file('mock.html', '<h1>Mock</h1><img src="shots/b.jpg"><img src=\'shots/a.png\'><img src="http://example.com/x.png"><a href="https://example.com">site</a>');
	const ready = await prepared({ title: 'Release', tabs: [{ label: 'Notes', content: { file: notes } }, { label: 'Mock', content: { file: page } }, { label: 'Diff', content: { diff: '+a\n-b' } }] }, at.roots);
	expect(ready.prepared.view).toEqual({
		v: 1,
		title: 'Release',
		tabs: [
			{ label: 'Notes', content: { markdown, media: { 'shots/a.png': 0, './shots/a.png': 0 } } },
			{ label: 'Mock', content: { page: '<h1>Mock</h1><img src="media:1"><img src=\'media:0\'><img src="http://example.com/x.png"><a href="https://example.com">site</a>' } },
			{ label: 'Diff', content: { diff: '+a\n-b' } },
		],
	});
	expect(ready.prepared.media.map((item) => item.type)).toEqual(['image/png', 'image/jpeg']);
	expect(ready.files.map((file) => file.path)).toEqual([notes, join(at.dir, 'shots', 'a.png'), page, join(at.dir, 'shots', 'b.jpg')]);
});

test('a Markdown image inside code or behind an escape stays literal text, and a real image beside it goes up', async () => {
	const at = project();
	writeFileSync(join(at.dir, 'shots', 'a(b).png'), MEDIA.png);
	const source = [
		'Write `![example](missing-example.png)` for an image.',
		'',
		'```markdown',
		'![example](missing-example.png)',
		'```',
		'',
		'\\![escaped](missing-example.png) and the real one: ![shot](shots/a(b).png "A title")',
	].join('\n');
	const ready = await prepared({ tabs: [{ label: 'Docs', content: { markdown: source, base: at.dir } }] }, at.roots);
	expect(ready.prepared.view.tabs[0]?.content).toEqual({ markdown: source, media: { 'shots/a(b).png': 0 } });
	expect(ready.files).toEqual([{ path: join(at.dir, 'shots', 'a(b).png'), bytes: MEDIA.png.length }]);
	expect((await prepared({ tabs: [{ label: 'Docs', content: { markdown: '~~~\n![x](missing.png)', base: at.dir } }] }, at.roots)).files).toEqual([]);
});

test('code in a quote or a list stays literal text, as the shell draws it, and a real image beside it goes up', async () => {
	const at = project();
	const sources = [
		'> ~~~md\n> ![example](missing-example.png)\n> ~~~\n\n![shot](shots/a.png)',
		'- code:\n    ~~~md\n    ![example](missing-example.png)\n    ~~~\n\n![shot](shots/a.png)',
		'- code:\n    ```md\n    ![example](missing-example.png)\n\n    ![another](missing-example.png)\n    ```\n\n![shot](shots/a.png)',
	];
	for (const source of sources) {
		const ready = await prepared({ tabs: [{ label: 'Docs', content: { markdown: source, base: at.dir } }] }, at.roots);
		expect(ready.prepared.view.tabs[0]?.content, source).toEqual({ markdown: source, media: { 'shots/a.png': 0 } });
		expect(ready.files, source).toEqual([{ path: join(at.dir, 'shots', 'a.png'), bytes: MEDIA.png.length }]);
	}
	const repeated = '![shot](shots/a.png)\n\n```md\n![shot](shots/a.png)\n```';
	const both = await prepared({ tabs: [{ label: 'Docs', content: { markdown: repeated, base: at.dir } }] }, at.roots);
	expect(both.prepared.view.tabs[0]?.content).toEqual({ markdown: repeated, media: { 'shots/a.png': 0 } });
});

test('an image in a table cell maps the destination the shell reads, and a code example of the same file stays unchanged', async () => {
	const at = project();
	writeFileSync(join(at.dir, 'a|b.png'), MEDIA.png);
	const source = '| Image |\n| --- |\n| ![shot](a\\|b.png) |\n\n`![example](a|b.png)`';
	const ready = await prepared({ tabs: [{ label: 'Docs', content: { markdown: source, base: at.dir } }] }, at.roots);
	expect(ready.prepared.view.tabs[0]?.content).toEqual({ markdown: source, media: { 'a|b.png': 0 } });
	expect(ready.files).toEqual([{ path: join(at.dir, 'a|b.png'), bytes: MEDIA.png.length }]);
	const server = host();
	const put = await published(server.client(), ready);
	const opened = await server.open(put.id);
	expect(opened.view).toEqual({ v: 1, tabs: [{ label: 'Docs', content: { markdown: source, media: { 'a|b.png': 0 } } }] });
	expect(opened.media).toEqual([expect.stringContaining(`/m/${put.id}/`)]);
	writeFileSync(join(at.dir, 'clip.mp4'), MEDIA.mp4);
	expect(await prepareView({ tabs: [{ label: 'A', content: { markdown: '![clip](clip.mp4)', base: at.dir } }] }, { roots: at.roots })).toMatchObject({ kind: 'refused', code: 'shape' });
});

test('a comment marker inside a quoted attribute opens no comment, and a later image goes up', async () => {
	const at = project();
	const ready = await prepared({ tabs: [{ label: 'Mock', content: { page: '<img alt="<!--"><img src="shots/a.png"><!-- <img src="missing.png"> -->', base: at.dir } }] }, at.roots);
	expect(ready.prepared.view.tabs[0]?.content).toEqual({ page: '<img alt="<!--"><img src="media:0"><!-- <img src="missing.png"> -->' });
	expect(ready.prepared.media).toHaveLength(1);
});

test('a page publishes the images of quoted, unquoted and entity-encoded src and poster attributes, through the same roots', async () => {
	const at = project();
	writeFileSync(join(at.dir, 'shots', 'a&b.png'), MEDIA.png);
	const page = '<!-- <img src=missing.png> --><img alt="x src=missing.png" src=shots/a.png><video poster = shots/b.jpg></video><img src="shots/a&amp;b.png"><img SRC = \'shots/a.png\'>';
	const ready = await prepared({ tabs: [{ label: 'Mock', content: { page, base: at.dir } }] }, at.roots);
	expect(ready.prepared.view.tabs[0]?.content).toEqual({
		page: '<!-- <img src=missing.png> --><img alt="x src=missing.png" src=media:0><video poster =media:1></video><img src="media:2"><img SRC = \'media:0\'>',
	});
	expect(ready.prepared.media.map((item) => item.type)).toEqual(['image/png', 'image/jpeg', 'image/png']);
	writeFileSync(join(at.dir, '.env.png'), MEDIA.png);
	const roots = at.roots;
	expect(await prepareView({ tabs: [{ label: 'A', content: { page: '<img src=../outside.png>', base: at.dir } }] }, { roots })).toMatchObject({ kind: 'refused', code: 'outside-roots' });
	expect(await prepareView({ tabs: [{ label: 'A', content: { page: '<video poster=.env.png>', base: at.dir } }] }, { roots })).toMatchObject({ kind: 'refused', code: 'secret-file' });
	expect(await prepareView({ tabs: [{ label: 'A', content: { page: '<img src="&#46;&#46;/outside.png">', base: at.dir } }] }, { roots })).toMatchObject({ kind: 'refused', code: 'outside-roots' });
	expect(await prepareView({ tabs: [{ label: 'A', content: { page: '<img srcset="shots/a.png 1x, shots/b.jpg 2x">', base: at.dir } }] }, { roots })).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining('srcset') });
});

test('prepareView takes media of one 25 MiB KV value each and refuses a file 1 byte larger, before any upload', async () => {
	const at = project();
	const shot = (name: string, size: number) => {
		const path = join(at.dir, 'shots', `${name}.png`);
		writeFileSync(path, MEDIA.png);
		truncateSync(path, size);
		return path;
	};
	const paths = [shot('one', 25 * 1024 * 1024), shot('two', 25 * 1024 * 1024)];
	const gallery = (path: string) => ({ tabs: [{ label: 'Shots', content: { gallery: [{ path }] } }] });
	expect((await prepareView({ tabs: [{ label: 'Shots', content: { gallery: paths.map((path) => ({ path })) } }] }, { roots: at.roots })).kind).toBe('ok');
	expect(await prepareView(gallery(shot('over', 25 * 1024 * 1024 + 1)), { roots: at.roots })).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining('more than 26214400') });
});

test('prepareView refuses a view that fills no 25 MiB KV value before any upload, and takes 24 MiB in 100 tabs with labels of 1,000 characters', async () => {
	const at = project();
	expect(await prepareView({ tabs: [{ label: 'A', content: { diff: 'x'.repeat(25 * 1024 * 1024) } }] }, { roots: at.roots })).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining('without its media has at most') });
	const tabs = Array.from({ length: 100 }, (_, index) => ({ label: `${index}`.padEnd(1000, 'l'), content: { diff: 'x'.repeat(240 * 1024) } }));
	expect((await prepareView({ tabs }, { roots: at.roots })).kind).toBe('ok');
});

test('prepareView refuses a path outside the roots, a secret, a link that leaves the roots, a script and broken tabs', async () => {
	const at = project();
	const roots = at.roots;
	symlinkSync(join(at.root, 'outside.md'), join(at.dir, 'link.md'));
	at.file('.env', 'TOKEN=1');
	const cases: [Parameters<typeof prepareView>[0], string][] = [
		[{ tabs: [{ label: 'A', content: { file: join(at.root, 'outside.md') } }] }, 'outside-roots'],
		[{ tabs: [{ label: 'A', content: { file: join(at.dir, 'link.md') } }] }, 'outside-roots'],
		[{ tabs: [{ label: 'A', content: { file: join(at.dir, '.env') } }] }, 'secret-file'],
		[{ tabs: [{ label: 'A', content: { markdown: '![x](../outside.png)', base: at.dir } }] }, 'outside-roots'],
		[{ tabs: [{ label: 'A', content: { page: '<SCRIPT>alert(1)</SCRIPT>' } }] }, 'shape'],
		[{ tabs: [{ label: 'A', content: { markdown: '![x](notes.txt)', base: at.dir } }] }, 'shape'],
		[{ tabs: [] }, 'shape'],
		[{ tabs: [{ label: 'A', content: { diff: '' } }, { label: 'A', content: { diff: '' } }] }, 'shape'],
		[{ tabs: [{ label: '', content: { diff: '' } }] }, 'shape'],
	];
	at.file('notes.txt', 'not an image');
	for (const [input, code] of cases) expect(await prepareView(input, { roots }), JSON.stringify(input)).toMatchObject({ kind: 'refused', code });
	at.file('fake.png', 'no png at all');
	expect(await prepareView({ tabs: [{ label: 'A', content: { gallery: [{ path: join(at.dir, 'fake.png') }] } }] }, { roots })).toMatchObject({ kind: 'refused', code: 'shape' });
});

test('prepareView keeps a script page as written, and an image that its script draws goes up with its quotes', async () => {
	const at = project();
	const pageOf = async (page: string) => {
		const ready = await prepareView({ tabs: [{ label: 'A', content: { page, base: at.dir } }] }, { roots: at.roots, script: true });
		return ready.kind === 'ok' ? { content: ready.prepared.view.tabs[0]?.content, media: ready.prepared.media.length } : ready;
	};
	const code = '<a href="javascript:go()">Go</a><button onclick="go()">Go</button><script>const stats = {media:0};</script>';
	expect(await pageOf(code)).toEqual({ content: { page: code, script: true }, media: 0 });
	expect(await pageOf(`<script>one = "<img src=shots/a.png>"; two = '<img src="shots/a.png">';</script>`)).toEqual({ content: { page: `<script>one = "<img src=media:0>"; two = '<img src="media:0">';</script>`, script: true }, media: 1 });
	const built = '<script>board = `<img src="${shot.url}" srcset="${shot.wide} 2x">` + \'<img src="\' + url + \'">\';</script>';
	expect(await pageOf(built)).toEqual({ content: { page: built, script: true }, media: 0 });
	expect(await pageOf(`${built}<img src="gone.png">`)).toMatchObject({ kind: 'refused' });
	expect(await pageOf('<script>secret = "<img src=../outside.png>";</script>')).toMatchObject({ kind: 'refused', code: 'outside-roots' });
});

test.each([
	['a script', '<p>x</p><SCRIPT>go()</SCRIPT>', '<script'],
	['a handler', '<button onclick="go()">Go</button>', 'onclick'],
	['an unquoted handler', '<img src=x onerror=go()>', 'onerror'],
	['a javascript address', '<a href=" java&#10;script:go()">Go</a>', 'href'],
	['a javascript form', '<form action="javascript:go()"></form>', 'action'],
])('view put refuses %s without --script and names the flag', async (_, page, names) => {
	const refused = await prepareView({ tabs: [{ label: 'Board', content: { page } }] }, { roots: project().roots });
	const reason = refused.kind === 'refused' ? refused.reason : 'accepted';
	expect(reason).toContain('--script');
	expect(reason).toContain(names);
});

test('view put takes text about scripts and handlers without --script', async () => {
	const page = '<p title="on click: javascript:">Set onclick="x" or javascript: here</p><!-- onclick --><a href="https://example.com/?a=javascript:">Docs</a>';
	expect(await prepareView({ tabs: [{ label: 'A', content: { page } }] }, { roots: project().roots })).toMatchObject({ kind: 'ok' });
});

test('put writes every media object before the view object, under a new id of 22 characters, and a repeat is safe', async () => {
	const at = project();
	const server = host();
	const ready = await prepared({ tabs: [{ label: 'Shots', content: { gallery: [{ path: join(at.dir, 'shots', 'a.png') }, { path: join(at.dir, 'shots', 'b.jpg'), caption: 'B' }] } }] }, at.roots);
	const client = server.client();
	const first = await published(client, ready);
	expect(first.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
	expect(first.url).toBe(`${server.origin}/?v=${first.id}`);
	const puts = server.writes.filter((write) => write.startsWith('put '));
	expect(puts.map((write) => write.split(':')[0])).toEqual(['put m', 'put m', 'put g', 'put v']);
	const again = await published(client, ready, first.id);
	expect(again.id).toBe(first.id);
	const opened = await server.open(first.id);
	expect(opened.view).toEqual({ v: 1, tabs: [{ label: 'Shots', content: { gallery: [{ media: 0, type: 'image/png' }, { media: 1, type: 'image/jpeg', caption: 'B' }] } }] });
	expect((await fetch(opened.media[1] ?? '')).headers.get('Content-Type')).toBe('image/jpeg');
	expect(await client.has(first.id)).toEqual({ kind: 'present', tabs: ['Shots'], expiresAt: again.expiresAt });
});

test('a publish that fails after its media leaves the earlier view readable with its media', async () => {
	const at = project();
	const server = host();
	const client = server.client();
	const earlier = await published(client, await prepared({ tabs: [{ label: 'Old', content: { markdown: '![a](shots/a.png)', base: at.dir } }] }, at.roots));
	server.fail((request) => request.method === 'PUT' && path(request) === `/api/view/${earlier.id}`);
	const replacement = await prepared({ tabs: [{ label: 'New', content: { markdown: '![b](shots/b.jpg)', base: at.dir } }] }, at.roots);
	expect(await client.put(replacement.prepared, { id: earlier.id })).toMatchObject({ kind: 'uncertain', id: earlier.id });
	expect(server.writes.filter((write) => write.startsWith('put m:')).length).toBe(2);
	const opened = await server.open(earlier.id);
	expect(labelsOf(opened)).toEqual(['Old']);
	const media = await fetch(opened.media[0] ?? '');
	expect(media.headers.get('Content-Type')).toBe('image/png');
	expect(new Uint8Array(await media.arrayBuffer())).toEqual(MEDIA.png);
	server.fail((request) => request.method === 'PUT' && path(request).startsWith('/api/media/'));
	expect(await client.put(replacement.prepared, { id: earlier.id })).toMatchObject({ kind: 'refused', reason: expect.stringContaining('No view changed') });
	expect(labelsOf(await server.open(earlier.id))).toEqual(['Old']);
});

test('context asks again while the view is not visible yet, and reports missing after the late window', async () => {
	const at = project();
	const ready = await prepared({ tabs: [{ label: 'A', content: { diff: '+a' } }] }, at.roots);
	let hide = false;
	const server = host({ hidden: (key, read) => hide && key.startsWith('v:') && read <= 3 });
	const put = await published(server.client(), ready);
	hide = true;
	expect(await server.client().context(put.id, 'q1', { markdown: 'Which one?' })).toEqual({ kind: 'ok' });
	expect(await server.client(0).context('AAAAAAAAAAAAAAAAAAAAAA', 'q1', { markdown: 'Which one?' })).toEqual({ kind: 'missing' });
	expect(await server.client(0).has('AAAAAAAAAAAAAAAAAAAAAA')).toEqual({ kind: 'missing' });
	expect(await server.client().delete(put.id)).toEqual({ kind: 'ok' });
	expect(await server.client().delete(put.id)).toEqual({ kind: 'missing' });
	expect(await viewClient({ origin: server.origin, uploadKey: 'another-key-0123456789' }).has(put.id)).toMatchObject({ kind: 'refused', status: 401 });
	await expect(viewClient({ origin: 'http://127.0.0.1:9', uploadKey: UPLOAD_KEY }).context(put.id, 'q1', { markdown: 'x' })).rejects.toThrow('no answer');
});

test('two questions on one view each show their own text', async () => {
	const at = project();
	const server = host();
	const views = server.client();
	const put = await published(views, await prepared({ tabs: [{ label: 'Diff', content: { diff: '+a' } }] }, at.roots));
	const { chat } = setup({ viewOrigin: ORIGIN, views });
	await chat.send(yesNo({ markdown: 'Merge the fix now?' }, { view: put.id }), { ref: 'merge' });
	await chat.send(yesNo({ markdown: 'Ship it to staging?' }, { view: put.id }), { ref: 'ship' });
	expect((await server.open(put.id, 'merge')).context).toEqual({ markdown: 'Merge the fix now?' });
	expect((await server.open(put.id, 'ship')).context).toEqual({ markdown: 'Ship it to staging?' });
	expect((await server.open(put.id)).context).toBeUndefined();
});

test('a question with 3 options and a view with 3 tabs opens on the picked tab, and a tab the view lacks is refused', async () => {
	const at = project();
	const server = host();
	const views = server.client();
	const tabs = ['A: Compact', 'B: Wide', 'C: Split'];
	const put = await published(views, await prepared({ tabs: tabs.map((label) => ({ label, content: { page: `<h1>${label}</h1>` } })) }, at.roots));
	const { chat, server: telegram } = setup({ viewOrigin: ORIGIN, views });
	const spec = choice(
		{ markdown: 'Which layout should stay?' },
		tabs.map((label) => ({ label, tab: label })),
		{ view: put.id },
	);
	const sent = sentOf(await chat.send(spec, { ref: 'layout' }));
	const viewButton = () => {
		const markup = telegram.shows.get(sent.message)?.reply_markup;
		const rows: unknown[] = isRecord(markup) && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard.flat() : [];
		const button = rows.find((candidate) => isRecord(candidate) && isRecord(candidate.web_app));
		const url = isRecord(button) && isRecord(button.web_app) && isString(button.web_app.url) ? button.web_app.url : 'https://none.invalid';
		return new URL(url);
	};
	expect(viewButton().searchParams.get('q')).toBe('layout');
	expect(viewButton().searchParams.get('t')).toBeNull();
	expect(await chat.handle(tap({ ref: 'layout', button: 1, message: sent.message }))).toMatchObject({ kind: 'answered' });
	expect(Object.fromEntries(viewButton().searchParams)).toEqual({ v: put.id, q: 'layout', t: 'B: Wide' });
	expect(viewButton().origin).toBe(ORIGIN);

	const lacking = choice({ markdown: 'Which one?' }, [{ label: 'A', tab: 'A: Compact' }, { label: 'D', tab: 'D: Grid' }], { view: put.id });
	expect(await chat.send(lacking, { ref: 'lacking' })).toMatchObject({ kind: 'refused', code: 'shape', reason: expect.stringContaining('"D: Grid"') });
	expect(await chat.get('lacking')).toBeUndefined();
});

test('a context write that fails after an edit is repaired by flush', async () => {
	const at = project();
	const server = host();
	const views = server.client();
	const put = await published(views, await prepared({ tabs: [{ label: 'Diff', content: { diff: '+a' } }] }, at.roots));
	const { chat } = setup({ viewOrigin: ORIGIN, views });
	const sent = sentOf(await chat.send(yesNo({ markdown: 'Merge the fix now?' }, { view: put.id }), { ref: 'merge' }));
	server.fail((request) => request.method === 'PUT' && path(request).endsWith('/context/merge'));
	expect(await chat.edit(sent, { markdown: 'Merge the fix to main now?' })).toMatchObject({ kind: 'ok' });
	expect((await server.open(put.id, 'merge')).context).toEqual({ markdown: 'Merge the fix now?' });
	const owed = await chat.get('merge');
	expect(owed && owed.shown.want > owed.shown.done).toBe(true);
	await chat.flush();
	expect((await server.open(put.id, 'merge')).context).toEqual({ markdown: 'Merge the fix to main now?' });
	const repaired = await chat.get('merge');
	expect(repaired?.shown.done).toBe(repaired?.shown.want ?? -1);
});

test('a spec and a plain Sent cannot name another origin', async () => {
	const fake = fakeViews();
	const { chat, server: telegram } = setup({ viewOrigin: ORIGIN, views: fake.views });
	const id = 'Zr8kQ2vT0mN4xW6yB1cD3e';
	expect(await chat.send(message({ markdown: 'See the view.' }, { view: `https://evil.example/?v=${id}` }))).toMatchObject({ kind: 'refused', code: 'shape' });
	const sent = sentOf(await chat.send(message({ markdown: 'See the view.' }, { view: id })));
	expect(sent.view).toEqual({ id, origin: ORIGIN });
	const calls = telegram.count;
	expect(await chat.edit({ ...sent, view: { id, origin: 'https://evil.example' } }, { markdown: 'See it here.' })).toMatchObject({ kind: 'refused', code: 'origin' });
	expect(telegram.count).toBe(calls);
});

test('a question keeps the view origin its ask stored after the configured one moved, and a plain Sent of the old origin is refused', async () => {
	const id = 'Zr8kQ2vT0mN4xW6yB1cD3e';
	const OLD = 'https://old.example.com';
	const before = setup({ viewOrigin: OLD, views: fakeViews().views });
	const asked = sentOf(await before.chat.send(yesNo({ markdown: 'Merge now?' }, { view: id }), { ref: 'old' }));
	const plain = sentOf(await before.chat.send(message({ markdown: 'See the view.' }, { view: id })));
	const { chat: moved } = setup({ viewOrigin: ORIGIN, views: fakeViews().views, store: before.inner, call: before.server.call });
	const viewRow = (message: number) => JSON.stringify(before.server.shows.get(message)?.reply_markup);

	expect(await moved.edit(asked, { markdown: 'Merge to main now?' })).toMatchObject({ kind: 'ok', ref: 'old' });
	expect(await moved.close('old', { markdown: 'Merged.' })).toMatchObject({ kind: 'ok', status: 'closed', warnings: [{ code: 'not-shown' }] });
	expect(viewRow(asked.message)).toContain(`${OLD}/?v=${id}&q=old`);
	expect(viewRow(asked.message)).not.toContain(ORIGIN);
	expect((await moved.get('old'))?.status).toBe('closed');

	const calls = before.server.count;
	expect(await moved.edit(plain, { markdown: 'See it here.' })).toMatchObject({ kind: 'refused', code: 'origin' });
	expect(before.server.count).toBe(calls);
});

test('after the configured origin moved, a question writes no context to the new host, counts as shown and warns not-shown', async () => {
	const at = project();
	const ready = await prepared({ tabs: [{ label: 'Diff', content: { diff: '+a' } }] }, at.roots);
	const hostAt = (origin: string) => {
		const memory = memoryStorage();
		const handle = createViewHandler({ storage: memory.storage, botId: BOT, allowedUsers: [USER], uploadKey: UPLOAD_KEY, mediaKey: MEDIA_KEY, publicKey: hex });
		const views = viewClient({ origin, uploadKey: UPLOAD_KEY, fetch: handle });
		const context = async (id: string, ref: string) => {
			const response = await handle(new Request(`${origin}/api/view?v=${id}&q=${ref}`, { headers: { Authorization: `tma ${await launch()}` } }));
			const json: unknown = await response.json();
			return isRecord(json) ? json.context : undefined;
		};
		return { views, context };
	};
	const OLD = 'https://old.example.com';
	const NEW = 'https://new.example.com';
	const old = hostAt(OLD);
	const moved = hostAt(NEW);
	const id = (await published(old.views, ready)).id;
	await published(moved.views, ready, id);

	const before = setup({ viewOrigin: OLD, views: old.views });
	const asked = sentOf(await before.chat.send(yesNo({ markdown: 'Merge now?' }, { view: id }), { ref: 'origin_review' }));
	const after = setup({ viewOrigin: NEW, views: moved.views, store: before.inner, call: before.server.call });

	expect(await after.chat.edit(asked, { markdown: 'Merge to main now?' })).toMatchObject({ kind: 'ok', warnings: [{ code: 'not-shown' }] });
	await after.chat.flush();
	const question = await after.chat.get('origin_review');
	expect(question?.shown).toMatchObject({ failures: 0, error: expect.stringContaining(OLD) });
	expect(question?.shown.done).toBe(question?.shown.want ?? -1);
	expect(JSON.stringify(before.server.shows.get(asked.message)?.reply_markup)).toContain(`${OLD}/?v=${id}&q=origin_review`);
	expect(await old.context(id, 'origin_review')).toEqual({ markdown: 'Merge now?' });
	expect(await moved.context(id, 'origin_review')).toBeUndefined();
});

test('a view with roles reaches its host, and has names its options and the recommended one', async () => {
	const at = host();
	const client = at.client();
	const tabs = [{ label: 'Now: today', role: 'comparison' as const }, { label: 'Größer', role: 'option' as const, recommended: false }, { label: 'Wide', role: 'option' as const, recommended: true }].map((tab) => ({ ...tab, content: { markdown: tab.label } }));
	const ready = await prepareView({ tabs }, { roots: [] });
	if (ready.kind !== 'ok') throw new Error(ready.reason);
	const put = await client.put(ready.prepared);
	if (put.kind !== 'ok') throw new Error(put.reason);
	expect(await client.has(put.id)).toMatchObject({ kind: 'present', tabs: ['Now: today', 'Größer', 'Wide'], options: ['Größer', 'Wide'], recommended: 'Wide' });

	const compared = await prepareView({ tabs: tabs.slice(0, 1) }, { roots: [] });
	if (compared.kind !== 'ok') throw new Error(compared.reason);
	const only = await client.put(compared.prepared);
	if (only.kind !== 'ok') throw new Error(only.reason);
	expect(await client.has(only.id)).toEqual({ kind: 'present', tabs: ['Now: today'], options: [], expiresAt: only.expiresAt });
});

test('a view with roles is refused before any upload when the host does not know them, and a view without roles still goes there', async () => {
	const requests: string[] = [];
	const old = viewClient({
		origin: 'https://views.example.com',
		uploadKey: UPLOAD_KEY,
		fetch: async (request) => {
			requests.push(`${request.method} ${path(request).split('/').slice(0, 3).join('/')}`);
			return path(request) === '/api/version' ? Response.json({ version: '0.1.3', formats: [1, 'answers'] }) : Response.json({});
		},
	});
	const media = [{ type: 'image/png', bytes: MEDIA.png }];
	const view = { v: 1 as const, tabs: [{ label: 'Wide', content: { page: '<img src="media:0">' } }] };
	expect(await old.put({ view: { ...view, tabs: view.tabs.map((tab) => ({ ...tab, role: 'option' as const })) }, media })).toMatchObject({ kind: 'refused', reason: expect.stringContaining('view deploy') });
	expect(requests).toEqual(['GET /api/version']);
	expect(await old.put({ view, media })).toMatchObject({ kind: 'ok' });
	expect(requests.slice(1)).toEqual(['PUT /api/media', 'PUT /api/view']);
});

test('picks go to an older host as before, without user ids and without the picks that need them, and with them to a host that lists own', async () => {
	const picks = [{ by: 'Dana', user: USER, label: 'Wide', comment: 'More air' }, { by: 'Eli', user: 112, label: 'Not yet' }];
	const nameless = [{ user: USER, label: 'Wide' }];
	const sentTo = async (formats: string[]) => {
		const bodies: unknown[] = [];
		const client = viewClient({
			origin: ORIGIN,
			uploadKey: UPLOAD_KEY,
			fetch: async (request) => {
				if (request.method === 'GET') return Response.json({ version: '0.3.0', formats });
				bodies.push(await request.json());
				return Response.json({});
			},
		});
		for (const list of [picks, nameless]) expect(await client.context('v'.repeat(22), 'ask1', { markdown: 'Which?' }, undefined, list)).toEqual({ kind: 'ok' });
		return bodies;
	};
	const body = { markdown: 'Which?' };
	expect(await sentTo(['answers', 'picks'])).toEqual([{ body, picks: [{ by: 'Dana', label: 'Wide', comment: 'More air' }, { by: 'Eli', label: 'Not yet' }] }, body]);
	expect(await sentTo(['answers', 'picks', 'own'])).toEqual([{ body, picks }, { body, picks: nameless }]);
});
