import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { printed } from '../commands/result.ts';
import { commands } from '../commands/table.ts';
import { decoded, picture } from '../label/fixtures.ts';
import { findBrowser } from './shots.ts';

setDefaultTimeout(120_000);

const browser = findBrowser(process.env);
const withBrowser = test.skipIf(browser === undefined && !process.env.CI);

let dir = '';
const shotDirs: string[] = [];
beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), 'tau-shots-')));
	const ink = (every: number) => picture(800, 290, (x, y) => ((y * 800 + x) % every < 8 ? [20, 20, 20] : [250, 250, 250]));
	writeFileSync(join(dir, 'empty.png'), ink(232_000));
	writeFileSync(join(dir, 'drawn.png'), ink(1_600));
	writeFileSync(join(dir, 'large.png'), picture(1600, 900, (x) => (x % 200 < 100 ? [20, 20, 20] : [250, 250, 250])));
	writeFileSync(join(dir, 'wide.html'), '<style>body { margin: 0; height: 1500px; background: #ff0000; } @media (width < 600px) { body { background: #0000ff; } }</style>');
	writeFileSync(join(dir, 'fits.html'), '<style>img { max-width: 100%; }</style><pre style="overflow-x: auto"><code>' + 'a long line of code '.repeat(20) + '</code></pre><div style="overflow: hidden; border-radius: 12px"><img src="drawn.png"></div>');
	for (const name of ['empty', 'drawn']) {
		writeFileSync(join(dir, `${name}.html`), `<style>img { max-width: 100%; }</style><p>The change:</p><img src="drawn.png"><img src="${name}.png">`);
		writeFileSync(join(dir, `${name}.md`), `![The change](${name}.png)`);
	}
});
afterAll(() => {
	for (const path of [dir, ...shotDirs]) rmSync(path, { recursive: true, force: true });
});

async function put(tabs: { label: string; file: string }[], { chrome = browser ?? 'no browser', script = false, raw = true } = {}) {
	const fake = mkdtempSync(join(dir, 'fake-'));
	const log: string[] = [];
	const command = commands.find(({ name }) => name === 'view put');
	const result = await command?.invoke({ raw, script, tabs }, { env: { TELEGRAM_AGENT_UI_FAKE: fake, HOME: dir, CHROME_PATH: chrome }, roots: [dir], cwd: dir, log: (line) => log.push(line), signal: new AbortController().signal });
	const out = result ? printed(result) : {};
	const shots = Array.isArray(out.shots) ? out.shots.map(String) : [];
	if (shots[0] !== undefined) shotDirs.push(dirname(shots[0]));
	return { out, shots, log: log.join('\n'), published: existsSync(join(fake, 'views.jsonl')) };
}

withBrowser('view put prints a picture of each page tab at 1280 px beside 390 px', async () => {
	const { out, shots, log, published } = await put([{ label: 'Page', file: 'wide.html' }, { label: 'Notes', file: 'drawn.md' }, { label: 'Other', file: 'drawn.html' }, { label: 'Shots', file: 'large.png' }]);
	expect(out).toMatchObject({ id: expect.any(String) });
	expect(published).toBe(true);
	expect(shots).toHaveLength(2);
	expect(log).toContain('open each picture');
	const { width, height, at } = decoded(readFileSync(shots[0] ?? ''));
	expect(width).toBeGreaterThan(1280 + 390);
	expect(height).toBeGreaterThan(1500);
	expect([at(600, 1400), at(1500, 1400)]).toEqual(['#FF0000', '#0000FF']);
});

const SITE = '<!doctype html><html><head><style>:root { background: #faf9f7; color: #241f38; } main { padding: 20px; }';
const OWN = 'body { margin: 0; background: #faf9f7; color: #241f38; }';

withBrowser.each([
	['a page with its own ground on html alone', `${SITE}</style></head><body><main>Get involved</main>`, 'in the light theme its body is rgb(255, 255, 255) on a page of rgb(250, 249, 247)'],
	['a page as wide as the phone', '<style>* { margin: 0; } main { width: 100vw; }</style><main>Get involved</main>', 'its <main> ends 16 px outside a screen of 390 px'],
	['text that takes its colour from the theme and its ground from the page', '<style>p { background: #fff; }</style><p>Get involved</p>', 'in the dark theme its text "Get involved" is rgb(255, 255, 255) on rgb(255, 255, 255)'],
])('view put refuses %s, with and without scripts, and takes it with --raw', async (_, html, named) => {
	writeFileSync(join(dir, 'site.html'), html);
	const tabs = [{ label: 'After', file: 'fits.html' }, { label: 'Before', file: 'site.html' }];
	for (const script of [false, true]) {
		const { out, published } = await put(tabs, { raw: false, script });
		expect(out).toMatchObject({ error: 'refused', code: 'shape', message: expect.stringContaining(`tab "Before": the theme of the view draws over the page: ${named}. Put the view with --raw`) });
		expect(published).toBe(false);
		expect((await put(tabs, { script })).published).toBe(true);
	}
});

withBrowser.each([
	['a page that sets its own body', `${SITE}${OWN}</style></head><body><main style="width: 100vw">Get involved</main>`],
	['a page that uses the theme', '<style>p { background: var(--background); } pre { overflow-x: auto; } code { display: inline-block; width: 380px; }</style><p>Get involved</p><pre><code>code</code></pre>'],
	['a page with a ground for each colour scheme', '<style>p { background: #eee; } @media (prefers-color-scheme: dark) { p { background: #222; } }</style><p>Get involved</p>'],
	['a page with text on a picture', '<style>p { background: url(data:image/gif;base64,R0lGODlhAQABAAAAACw=) #fff; }</style><p>Get involved</p>'],
])('view put publishes %s in the theme of the view', async (_, html) => {
	writeFileSync(join(dir, 'site.html'), html);
	const { out, published } = await put([{ label: 'After', file: 'site.html' }], { raw: false });
	expect(out).not.toHaveProperty('error');
	expect(published).toBe(true);
});

withBrowser('the picture of a page shows the dark theme of a phone beside the light one', async () => {
	writeFileSync(join(dir, 'themed.html'), '<p style="height: 300px">Notes</p>');
	const { shots } = await put([{ label: 'Page', file: 'themed.html' }], { raw: false });
	const { width, at } = decoded(readFileSync(shots[0] ?? ''));
	expect(width).toBeGreaterThan(1280 + 390 + 390);
	expect([at(600, 300), at(1500, 300), at(1900, 300)]).toEqual(['#FFFFFF', '#FFFFFF', '#000000']);
});

withBrowser('view put runs no script of a page on this machine, and names the tab it did not open', async () => {
	let asked = 0;
	using server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => (asked++, new Response('')) });
	const address = `http://127.0.0.1:${server.port}/`;
	writeFileSync(join(dir, 'board.html'), `<p>Board</p><script>fetch('${address}', { mode: 'no-cors' }); new Image().src = '${address}';</script>`);
	const { out, shots, log } = await put([{ label: 'Board', file: 'board.html' }, { label: 'Notes', file: 'drawn.md' }], { script: true });
	expect(out).toMatchObject({ id: expect.any(String) });
	expect(shots).toEqual([]);
	expect(log).toContain('warning unseen: tab "Board" runs scripts');
	expect(asked).toBe(0);
});

withBrowser.each([
	['a page', ['empty.html'], 'picture 2 (800 x 290)'],
	['a Markdown tab', ['empty.md'], 'picture 1 (800 x 290)'],
	['a gallery', ['drawn.png', 'empty.png'], 'picture 2 (800 x 290)'],
])('view put refuses %s with a picture that shows almost nothing, and publishes nothing', async (_, files, named) => {
	const { out, published } = await put([{ label: 'After', file: 'drawn.html' }, ...files.map((file) => ({ label: 'Before', file }))]);
	expect(out).toMatchObject({ error: 'refused', code: 'shape', message: expect.stringContaining(`tab "Before": ${named}`) });
	expect(published).toBe(false);
});

withBrowser.each([
	['a picture in a box that scrolls sideways', '<div style="margin: 0 16px; overflow-x: auto"><img src="drawn.png" style="width: 760px"></div>', 'picture 1 is 760 px wide on a screen of 390 px, which shows 358 px of it'],
	['a picture wider than the page', '<p>The change:</p><img src="drawn.png"><img src="drawn.png" style="max-width: none">', 'picture 2 is 800 px wide on a screen of 390 px'],
	['a picture cut at its left edge', '<div style="margin-left: 200px; overflow: hidden"><img src="drawn.png" style="width: 300px; margin-left: -100px"></div>', 'picture 1 is 300 px wide on a screen of 1280 px, which shows 200 px of it'],
])('view put refuses %s, and publishes nothing', async (_, html, named) => {
	writeFileSync(join(dir, 'cut.html'), `<style>body { margin: 0; } img { display: block; max-width: 100%; } div img { max-width: none; }</style>${html}`);
	const { out, published } = await put([{ label: 'After', file: 'fits.html' }, { label: 'Before', file: 'cut.html' }]);
	expect(out).toMatchObject({ error: 'refused', code: 'shape', message: expect.stringContaining(`tab "Before": ${named}`) });
	expect(published).toBe(false);
});

const FOLDING = '<style>body { margin: 0; } img { display: block; max-width: 100%; } aside { width: 260px; height: 600px; } small { display: block; width: 90px; height: 40px; } @media (width < 768px) { aside, small { display: none; } }</style>';
const DRAWING = '<aside>Inbox and accounts</aside><main>Files</main>';

withBrowser.each([
	['stands alone', DRAWING],
	['stands above its desktop picture', `${DRAWING}<img src="large.png">`],
	['stands below a picture too narrow for a desktop', `<img src="drawn.png">${DRAWING}`],
])('view put refuses a drawing that folds on a phone and %s, and publishes nothing', async (_, html) => {
	writeFileSync(join(dir, 'folds.html'), FOLDING + html);
	const { out, published } = await put([{ label: 'After', file: 'fits.html' }, { label: 'Before', file: 'folds.html' }]);
	expect(out).toMatchObject({ error: 'refused', code: 'shape', message: expect.stringContaining('tab "Before": a phone hides a part of 260 x 600 px that a desktop shows, "Inbox and accounts"') });
	expect(published).toBe(false);
});

withBrowser.each([
	['a drawing that folds on a phone below its desktop picture', `<img src="large.png">${DRAWING}`],
	['a page that hides only a small part on a phone', '<small>Menu</small><main>Files</main>'],
])('view put publishes %s', async (_, html) => {
	writeFileSync(join(dir, 'folds.html'), FOLDING + html);
	const { published } = await put([{ label: 'After', file: 'folds.html' }]);
	expect(published).toBe(true);
});

test('an empty CHROME_PATH publishes without pictures and without a warning', async () => {
	const { out, log, published } = await put([{ label: 'Page', file: 'empty.html' }], { chrome: '' });
	expect(out).not.toHaveProperty('shots');
	expect(log).toBe('');
	expect(published).toBe(true);
});

test.each([
	['a browser that ends at once', '/bin/false'],
	['a browser path that is missing', '/nowhere/chrome'],
])('with %s view put still publishes, and asks for a look at both widths', async (_, chrome) => {
	const { out, log, published } = await put([{ label: 'Page', file: 'empty.html' }], { chrome });
	expect(out).toMatchObject({ id: expect.any(String) });
	expect(out).not.toHaveProperty('shots');
	expect(published).toBe(true);
	expect(log).toMatch(/warning unseen: .*1280 px and 390 px/);
});
