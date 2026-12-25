import { expect, test } from 'bun:test';
import { PAGE_BRIDGE, PAGE_BRIDGE_HASH, PAGE_LINKS, PAGE_LINKS_HASH } from './bridge.ts';
import { BOT, ID, launchKey, MEDIA_KEY, memoryStorage, ORIGIN, UPLOAD_KEY, USER } from './fixtures.ts';
import { createViewHandler } from './handler.ts';
import { PLACEHOLDER_SVG } from './media.ts';
import { LATE_KEY, SHELL_LIB, SHELL_SCRIPT } from './shell.ts';

type Node = string | { t: string; c?: Node[]; k?: string; href?: string; telegram?: boolean; contact?: boolean; src?: string; alt?: string; start?: number; open?: boolean };
type Io = { fetch: (url: string, init: RequestInit) => Promise<Response>; sleep: (ms: number) => Promise<void>; now: () => number };
type Lib = {
	fetchRetry(url: string, init: RequestInit, io: Io): Promise<Response>;
	fetchContext(url: string, init: RequestInit, io: Io): Promise<unknown>;
	pagePrefix(vars: Record<string, string>, dark: boolean, raw: boolean, bridge: boolean, script: boolean): string;
	themeBlocks(theme: unknown, dark: boolean): Record<string, string>;
	resolveVars(names: string[], read: (name: string) => string): Record<string, string>;
	mediaIndexes(text: string): number[];
	resolveMedia(text: string, urls: Record<number, string | undefined>): string;
	mapIndexes(map: Record<string, number>): number[];
	imageSource(src: string, images?: { urls: (string | undefined)[]; map: Record<string, number> }): string | undefined;
	safeLink(href: string): { href: string; telegram: boolean } | null;
	markdownBlocks(text: string): Node[];
	diffLines(text: string): Node[];
	contextNodes(body: unknown): Node[];
	galleryItems(gallery: unknown, urls: (string | undefined)[]): { kind: 'image' | 'video'; index: number; src: string; caption: string }[];
	TAGS: string[];
	PLACEHOLDER: string;
};
const names = ['fetchRetry', 'fetchContext', 'pagePrefix', 'themeBlocks', 'resolveVars', 'mediaIndexes', 'mapIndexes', 'resolveMedia', 'imageSource', 'safeLink', 'markdownBlocks', 'diffLines', 'contextNodes', 'galleryItems', 'TAGS', 'PLACEHOLDER'];
const lib = new Function(`'use strict';\n${SHELL_LIB}\nreturn { ${names.join(', ')} };`)() as Lib;

const texts = (nodes: Node[]): string[] => nodes.flatMap((node) => (typeof node === 'string' ? [node] : texts(node.c ?? [])));
const elements = (nodes: Node[]): Exclude<Node, string>[] => nodes.flatMap((node) => (typeof node === 'string' ? [] : [node, ...elements(node.c ?? [])]));

test('the served script holds the library, no backtick, no ${ and no closing script tag, and compiles', () => {
	expect(SHELL_SCRIPT).toContain(SHELL_LIB);
	expect(SHELL_SCRIPT).not.toContain('`');
	expect(SHELL_SCRIPT).not.toContain('${');
	expect(SHELL_SCRIPT.toLowerCase()).not.toContain('</script');
	expect(() => new Function(SHELL_SCRIPT)).not.toThrow();
});

async function published(hidden: (key: string, read: number) => boolean) {
	const { hex, launch } = await launchKey();
	let live = false;
	const memory = memoryStorage({ hidden: (key, read) => live && hidden(key, read) });
	const handle = createViewHandler({ storage: memory.storage, botId: BOT, allowedUsers: [USER], uploadKey: UPLOAD_KEY, mediaKey: MEDIA_KEY, publicKey: hex });
	const expiresAt = Date.now() + 86_400_000;
	const upload = (path: string, body: string, type = 'application/json') => handle(new Request(`${ORIGIN}${path}`, { method: 'PUT', headers: { Authorization: `Bearer ${UPLOAD_KEY}`, 'Content-Type': type }, body }));
	await upload(`/api/view/${ID}`, JSON.stringify({ generation: 'g1', expiresAt, media: [], view: { v: 1, tabs: [{ label: 'A', content: { markdown: 'a' } }] } }));
	expect((await upload(`/api/view/${ID}/context/ask1`, JSON.stringify({ markdown: 'Ship it?' }))).status).toBe(200);
	memory.reads.clear();
	live = true;
	const clock = { now: 0, asks: 0 };
	const io: Io = {
		fetch: (url, init) => {
			clock.asks++;
			return handle(new Request(new URL(url, ORIGIN).href, init));
		},
		sleep: async (ms) => {
			clock.now += ms;
		},
		now: () => clock.now,
	};
	const init = { headers: { Authorization: `tma ${await launch()}` } };
	return { io, init, clock, url: `/api/view?v=${ID}&q=ask1` };
}

test('a view that a storage shows late is asked for again until it shows, for up to 10 s', async () => {
	expect(LATE_KEY).toEqual({ window: 10_000, pause: 1_000 });
	for (const [late, status, asks] of [
		[0, 200, 1],
		[4, 200, 5],
		[10, 200, 11],
		[11, 404, 11],
	] as const) {
		const at = await published((key, read) => key === `v:${ID}` && read <= late);
		expect((await lib.fetchRetry(at.url, at.init, at.io)).status, String(late)).toBe(status);
		expect(at.clock, String(late)).toEqual({ now: (asks - 1) * 1_000, asks });
	}
});

test('a context that a storage shows after its view is asked for again, for up to 10 s', async () => {
	const late = await published((key, read) => key === `c:${ID}:ask1` && read === 1);
	const first = await lib.fetchRetry(late.url, late.init, late.io);
	expect(((await first.json()) as { context?: unknown }).context).toBeUndefined();
	expect(await lib.fetchContext(late.url, late.init, late.io)).toMatchObject({ context: { markdown: 'Ship it?' } });
	expect(late.clock).toEqual({ now: 1_000, asks: 2 });
	const never = await published((key) => key === `c:${ID}:ask1`);
	expect(await lib.fetchContext(never.url, never.init, never.io)).toBeNull();
	expect(never.clock).toEqual({ now: 10_000, asks: 10 });
});

const STATIC = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src '${PAGE_BRIDGE_HASH}' '${PAGE_LINKS_HASH}'; style-src https: 'unsafe-inline'; img-src https: data: blob:; media-src https: data: blob:; font-src https: data:; connect-src data: blob:">`;
const VARS = { background: '#101010', foreground: '#fafafa' };

test('a page without scripts starts with the doctype, the policy that runs the scripts of the view alone, and the theme', () => {
	const prefix = lib.pagePrefix(VARS, true, false, true, false);
	expect(prefix).toStartWith(`<!doctype html>${STATIC}`);
	expect(prefix).toContain(':root { --background: #101010; --foreground: #fafafa; color-scheme: dark; }');
	expect([...prefix.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])).toEqual([PAGE_LINKS, PAGE_BRIDGE]);
});

test('a script page gets no policy of its own, a view of one tab no bridge, and a raw page no theme', () => {
	expect(lib.pagePrefix(VARS, true, true, false, true)).not.toContain('Content-Security-Policy');
	expect(lib.pagePrefix(VARS, true, true, false, false)).toBe(`<!doctype html>${STATIC}<meta name="viewport" content="width=device-width, initial-scale=1"><script>${PAGE_LINKS}</script>`);
});

test.each([
	['bridge', PAGE_BRIDGE, PAGE_BRIDGE_HASH],
	['link script', PAGE_LINKS, PAGE_LINKS_HASH],
])('the %s hash is the sha256 of its text', async (_, text, hash) => {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	expect(hash).toBe(`sha256-${Buffer.from(digest).toString('base64')}`);
});

test('a theme block wins in its own colour scheme, and a value that could leave its declaration is dropped', () => {
	const theme = { theme: { radius: '0.5rem' }, light: { background: '#fff', primary: 'red; } body { display: none' }, dark: { background: '#000', ring: 'x</style><script>' } };
	expect(lib.themeBlocks(theme, false)).toEqual({ radius: '0.5rem', background: '#fff' });
	expect(lib.themeBlocks(theme, true)).toEqual({ radius: '0.5rem', background: '#000' });
	expect(lib.resolveVars(['a', 'b', 'c'], (name) => ({ a: ' #fff ', b: '', c: 'x{y' })[name] ?? '')).toEqual({ a: '#fff' });
});

test('Markdown is drawn as text nodes: a tag Telegram does not draw stays text, a link opens only http, https, t.me, mailto or tel, an image only a media reference or a remote address', () => {
	const nodes = lib.markdownBlocks(
		[
			'# Title <b>bold</b>',
			'',
			'<script>alert(1)</script> and <img src=x onerror=alert(2)>',
			'',
			'[ok](https://example.com/a) [tg](t.me/somebot) [bad](javascript:alert(3)) [data](data:text/html,x) [mail](mailto:dana@example.com) <tel:+4924180>',
			'',
			'![shot](shot.png) ![remote](https://evil.example/x.png) ![gone](gone.png) ![unmapped](other.png) ![old](media:0)',
			'',
			'| a | b |',
			'| --- | --- |',
			'| `x` | **y** |',
			'',
			'- one',
			'- two',
			'',
			'```',
			'<b>code</b>',
			'```',
		].join('\n'),
	);
	expect(elements(nodes).every((node) => lib.TAGS.includes(node.t))).toBe(true);
	const all = texts(nodes).join('');
	expect(nodes[0]).toEqual({ t: 'h1', c: ['Title ', { t: 'strong', c: ['bold'] }] });
	expect(all).toContain('<script>alert(1)</script> and <img src=x onerror=alert(2)>');
	expect(all).toContain('<b>code</b>');
	const links = elements(nodes).filter((node) => node.t === 'a');
	expect(links.map((link) => [link.href, link.telegram])).toEqual([
		['https://example.com/a', false],
		['https://t.me/somebot', true],
		['mailto:dana@example.com', undefined],
		['tel:+4924180', undefined],
	]);
	const images = elements(nodes).filter((node) => node.t === 'img');
	const urls = [`${ORIGIN}/m/${ID}/g1/0?e=1&s=x`, ''];
	const map = { 'shot.png': 0, 'gone.png': 1 };
	expect(lib.mapIndexes({ ...map, 'again.png': 0 })).toEqual([0, 1]);
	expect(images.map((image) => lib.imageSource(image.src ?? '', { urls, map }))).toEqual([urls[0], 'https://evil.example/x.png', '', undefined, undefined]);
	expect(['http://a.example/x.png', '//a.example/x.png', 'file:///x.png'].map((src) => lib.imageSource(src, { urls, map }))).toEqual(['https://a.example/x.png', 'https://a.example/x.png', undefined]);
	expect(lib.imageSource('shot.png')).toBeUndefined();
	expect(lib.imageSource('toString', { urls, map })).toBeUndefined();
	expect(elements(nodes).map((node) => node.t)).toEqual(expect.arrayContaining(['h1', 'table', 'th', 'td', 'code', 'strong', 'ul', 'li', 'pre']));
});

test("the shell's placeholder is the image the host answers for a missing object", () => {
	expect(lib.PLACEHOLDER).toBe(`data:image/svg+xml,${encodeURIComponent(PLACEHOLDER_SVG)}`);
});

test('media references resolve to their URL, to a placeholder of their own after a failed probe, and stay as written without an entry', () => {
	const page = '<img src="media:0"><video src="media:1"></video><img src="media:7">';
	expect(lib.mediaIndexes(page)).toEqual([0, 1, 7]);
	const urls: (string | undefined)[] = ['https://a/0', ''];
	expect(lib.resolveMedia(page, urls)).toBe(`<img src="https://a/0"><video src="${lib.PLACEHOLDER}#1"></video><img src="media:7">`);
	expect(lib.mediaIndexes('<img src =media:3><img src=media:100><img src=media:1000><p>Requested = media:4</p>')).toEqual([3, 100]);
	expect(lib.resolveMedia('<img src="media:100">', { 100: 'https://a/100' })).toBe('<img src="https://a/100">');
	expect(lib.resolveMedia('<img src =media:0><p>Requested = media:0</p>', urls)).toBe('<img src =https://a/0><p>Requested = media:0</p>');
	expect(lib.resolveMedia('<style>a { background: url(media:0) }</style><script>x = {media:0}</script>', urls)).toBe('<style>a { background: url(https://a/0) }</style><script>x = {media:0}</script>');
});

test('a diff is one text line each, classed by its kind', () => {
	const lines = lib.diffLines('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-old <b>\n+new\n');
	expect(lines.map((line) => (typeof line === 'string' ? line : line.k))).toEqual(['meta', 'meta', 'meta', 'hunk', 'ctx', 'del', 'add']);
	expect(texts(lines)).toContain('-old <b>');
});

test('a gallery item is a video or an image from its URL, and has no src when its probe found it missing', () => {
	const gallery = [
		{ media: 0, type: 'image/png', caption: 'Before <b>' },
		{ media: 1, type: 'video/mp4', caption: 'The run' },
		{ media: 2, type: 'video/mp4' },
		{ media: 3, type: 'image/jpeg' },
		{ media: 'x', type: 'image/png' },
	];
	expect(lib.galleryItems(gallery, ['https://a/0', 'https://a/1', ''])).toEqual([
		{ kind: 'image', index: 0, src: 'https://a/0', caption: 'Before <b>' },
		{ kind: 'video', index: 1, src: 'https://a/1', caption: 'The run' },
		{ kind: 'video', index: 2, src: '', caption: '' },
		{ kind: 'image', index: 3, src: '', caption: '' },
	]);
	expect(lib.galleryItems(undefined, [])).toEqual([]);
});

test('a context draws Markdown, HTML and blocks alike', () => {
	expect(texts(lib.contextNodes({ markdown: 'Ship **it**?' })).join('')).toBe('Ship it?');
	expect(lib.contextNodes({ html: '<b>Ship</b> it &amp; go?<br>Now' })).toEqual([{ t: 'p', c: [{ t: 'strong', c: ['Ship'] }, ' it & go?', { t: 'br' }, 'Now'] }]);
	const telegram = [
		{ type: 'heading', text: 'Plan', size: 2 },
		{ type: 'paragraph', text: [{ type: 'bold', text: 'Ship' }, ' it, ', { type: 'mention', text: '@dana', username: 'dana' }, '?\nNow ', { type: 'url', text: 'here', url: 'https://a.example/' }] },
		{ type: 'expandable_blockquote', blocks: [{ type: 'paragraph', text: 'why' }] },
		{ type: 'list', items: [{ label: '2.', value: 2, type: '1', blocks: [{ type: 'paragraph', text: 'two' }] }] },
		{ type: 'list', items: [{ label: '•', has_checkbox: true, is_checked: true, blocks: [{ type: 'paragraph', text: 'done' }] }] },
		{ type: 'pre', text: 'a\nb', language: 'sh' },
		{ type: 'divider' },
		{ type: 'details', summary: 'More', blocks: [{ type: 'paragraph', text: 'x' }] },
		{ type: 'photo', photo: [] },
	];
	const nodes = JSON.parse(JSON.stringify(lib.contextNodes({ blocks: telegram })));
	expect(nodes).toEqual(JSON.parse(JSON.stringify(lib.contextNodes({ markdown: '## Plan\n\n**Ship** it, @dana?  \nNow [here](https://a.example)\n\n> why\n\n2. two\n\n- [x] done\n\n```sh\na\nb\n```\n\n---\n\n<details><summary>More</summary>x</details>' }))));
	expect(nodes.map((node: { t: string }) => node.t)).toEqual(['h2', 'p', 'blockquote', 'ol', 'ul', 'pre', 'hr', 'details']);
});

test.each<[string, string, Node[]]>([
	['Markdown inside an inline tag', '<u>one **two**</u><br>three', [{ t: 'p', c: [{ t: 'u', c: ['one ', { t: 'strong', c: ['two'] }] }, { t: 'br' }, 'three'] }]],
	['a quote below a line of text, with HTML alone inside', 'Five changes.\n<blockquote expandable><b>1</b> A **big** title.<br><b>2</b> Logos</blockquote>', [{ t: 'p', c: ['Five changes.'] }, { t: 'blockquote', c: [{ t: 'strong', c: ['1'] }, ' A **big** title.', { t: 'br' }, { t: 'strong', c: ['2'] }, ' Logos'] }]],
	['Markdown inside details after a blank line', '<details open><summary>The <i>plan</i></summary>\n\n- one\n\n</details>\nafter', [{ t: 'details', open: true, c: [{ t: 'summary', c: ['The ', { t: 'em', c: ['plan'] }] }, { t: 'ul', c: [{ t: 'li', c: ['one'] }] }] }, { t: 'p', c: ['after'] }]],
	['details inside details', '<details><summary>a</summary><details><summary>b</summary>c</details></details>', [{ t: 'details', c: [{ t: 'summary', c: ['a'] }, { t: 'details', c: [{ t: 'summary', c: ['b'] }, { t: 'p', c: ['c'] }] }] }]],
	['a table and a list', '<table><tr><th>a</th></tr></table>\n<ul><li>one</li></ul>', [{ t: 'div', k: 'wide', c: [{ t: 'table', c: [{ t: 'tr', c: [{ t: 'th', c: ['a'] }] }] }] }, { t: 'ul', c: [{ t: 'li', c: ['one'] }] }]],
	['the cells of a table on the side their column names', '| a | b | c |\n| :-: | --: | --- |\n| d | e | f |', [{ t: 'div', k: 'wide', c: [{ t: 'table', c: [{ t: 'thead', c: [{ t: 'tr', c: [{ t: 'th', k: 'center', c: ['a'] }, { t: 'th', k: 'right', c: ['b'] }, { t: 'th', c: ['c'] }] }] }, { t: 'tbody', c: [{ t: 'tr', c: [{ t: 'td', k: 'center', c: ['d'] }, { t: 'td', k: 'right', c: ['e'] }, { t: 'td', c: ['f'] }] }] }] }] }]],
	['the cells of an HTML table on the side they name', '<table><tr><th align="left">a</th><td align=right>b</td><td align="x">c</td></tr></table>', [{ t: 'div', k: 'wide', c: [{ t: 'table', c: [{ t: 'tr', c: [{ t: 'th', k: 'left', c: ['a'] }, { t: 'td', k: 'right', c: ['b'] }, { t: 'td', c: ['c'] }] }] }] }]],
	['a link, and one the shell may not open', '<a href="https://a.example/?a=1&amp;b=2">go</a> <a href="javascript:alert(1)">no</a>', [{ t: 'p', c: [{ t: 'a', href: 'https://a.example/?a=1&b=2', telegram: false, c: ['go'] }, ' ', { t: 'span', c: ['no'] }] }]],
	['entities, but none in code', 'a &lt;b&gt; &#8364; &nope; \u0060&lt;\u0060', [{ t: 'p', c: ['a <b> \u20ac &nope; ', { t: 'code', c: ['&lt;'] }] }]],
	['a tag that never closes and one Telegram does not draw as text', 'a <b>c <video src="x">d</video>', [{ t: 'p', c: ['a <b>c <video src="x">d</video>'] }]],
	['marks, spoilers, notes and formulas', '==a== ||b|| c[^1] $x^2$ for $5 and $6', [{ t: 'p', c: [{ t: 'mark', c: ['a'] }, ' ', { t: 'span', c: ['b'] }, ' c', { t: 'sup', c: ['1'] }, ' ', { t: 'code', c: ['x^2'] }, ' for $5 and $6'] }]],
	['addresses, e-mails and mentions as links, but no part of a word', 'https://a.example/x. d@a.example @dana a@b', [{ t: 'p', c: [{ t: 'a', href: 'https://a.example/x', telegram: false, c: ['https://a.example/x'] }, '. ', { t: 'a', href: 'mailto:d@a.example', contact: true, c: ['d@a.example'] }, ' ', { t: 'a', href: 'https://t.me/dana', telegram: true, c: ['@dana'] }, ' a@b'] }]],
	['a number at the start of a line as text, unless a list starts', 'Design\n6. The dot', [{ t: 'p', c: ['Design\n6. The dot'] }]],
	['an underlined line as a heading', 'Plan\n---\nnow', [{ t: 'h2', c: ['Plan'] }, { t: 'p', c: ['now'] }]],
	['HTML alone up to the blank line after a block, and Markdown again below', '<blockquote>a</blockquote>\n**b**\n\n**c**', [{ t: 'blockquote', c: ['a'] }, { t: 'p', c: ['\n**b**'] }, { t: 'p', c: [{ t: 'strong', c: ['c'] }] }]],
	['Markdown in a quote after a blank line', '<blockquote>a\n\n**b**</blockquote>\n**c**', [{ t: 'blockquote', c: [{ t: 'p', c: ['a'] }, { t: 'p', c: [{ t: 'strong', c: ['b'] }] }] }, { t: 'p', c: [{ t: 'strong', c: ['c'] }] }]],
	['the line after a quote as part of it', '> a\nb\n\nc', [{ t: 'blockquote', c: [{ t: 'p', c: ['a\nb'] }] }, { t: 'p', c: ['c'] }]],
	['no link inside a link', '[a @dana](https://a.example)', [{ t: 'p', c: [{ t: 'a', href: 'https://a.example/', telegram: false, c: ['a @dana'] }] }]],
	['a tag in code as text', '\u0060<b>x</b>\u0060', [{ t: 'p', c: [{ t: 'code', c: ['<b>x</b>'] }] }]],
])('Markdown draws %s', (_, source, nodes) => {
	expect(JSON.parse(JSON.stringify(lib.markdownBlocks(source)))).toEqual(nodes);
	expect(elements(nodes).every((node) => lib.TAGS.includes(node.t))).toBe(true);
});
