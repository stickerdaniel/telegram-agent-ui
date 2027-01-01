import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { isNat, isRecord, isString } from '../core/check.ts';
import type { PreparedView, StoredView } from '../core/types.ts';
import { SHELL_LIB } from './shell.ts';

export type Shots = { kind: 'ok'; shots: string[] } | { kind: 'blank'; reason: string } | { kind: 'failed'; reason: string };

const BROWSERS = [
	'/usr/bin/google-chrome',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/usr/bin/microsoft-edge',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/Applications/Chromium.app/Contents/MacOS/Chromium',
	'/Applications/Helium.app/Contents/MacOS/Helium',
	'/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

export const findBrowser = (env: Record<string, string | undefined>): string | undefined => (env.CHROME_PATH === undefined ? BROWSERS.find((path) => existsSync(path)) : env.CHROME_PATH || undefined);

const SCREENS = [
	{ width: 1280, height: 800 },
	{ width: 390, height: 844 },
];
const GAP = 24;
const WIDTH = SCREENS.reduce((sum, { width }) => sum + width + GAP, GAP);
const LIMITS = { height: 6_000, ms: 45_000 };
const BLANK = { share: 0.002, colour: 24, width: 300, height: 150 };

type Draw = { pagePrefix: (vars: object, dark: boolean, raw: boolean, bridge: boolean, script: boolean) => string; resolveMedia: (text: string, urls: readonly string[]) => string };
const isDraw = (value: unknown): value is Draw => isRecord(value) && typeof value.pagePrefix === 'function' && typeof value.resolveMedia === 'function';

function drawOf(): Draw {
	const lib: unknown = new Function(`'use strict';\n${SHELL_LIB}\nreturn { pagePrefix: pagePrefix, resolveMedia: resolveMedia };`)();
	if (!isDraw(lib)) throw new Error('SHELL_LIB has no pagePrefix and resolveMedia');
	return lib;
}

type Sheet = { label: string; html: string; script: boolean; shown: boolean };

function sheetsOf({ view, media }: PreparedView): Sheet[] {
	const draw = drawOf();
	const urls = media.map(({ type, bytes }) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`);
	const pictures = (indexes: readonly number[]) => indexes.map((index) => `<img src="${urls[index] ?? ''}">`).join('');
	const sheetOf = ({ label, content }: StoredView['tabs'][number]): Sheet => {
		if ('page' in content) {
			const script = content.script === true;
			return { label, script, shown: true, html: draw.pagePrefix({}, false, content.raw === true, false, script) + draw.resolveMedia(content.page, urls) };
		}
		const indexes = 'gallery' in content ? content.gallery.filter(({ type }) => type.startsWith('image/')).map((item) => item.media) : 'markdown' in content ? Object.values(content.media ?? {}) : [];
		return { label, script: false, shown: false, html: pictures(indexes) };
	};
	return view.tabs.map(sheetOf).filter(({ html }) => html !== '');
}

const sheetPage = ({ html, script }: Sheet) => `<!doctype html><meta charset="utf-8">
<style>body { display: flex; align-items: flex-start; gap: ${GAP}px; width: max-content; margin: 0; padding: ${GAP}px; background: #888; font: 20px system-ui, sans-serif; } figure { margin: 0; } figcaption { padding-bottom: 8px; color: #fff; } iframe { display: block; border: 0; background: #fff; }</style>
${SCREENS.map(({ width, height }) => `<figure><figcaption>${width} px</figcaption><iframe sandbox="allow-same-origin${script ? ' allow-scripts' : ''}" width="${width}" height="${height}" srcdoc="${html.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe></figure>`).join('\n')}`;

const MEASURE = `(async function () {
	if (document.readyState !== 'complete') await new Promise(function (resolve) { addEventListener('load', resolve); });
	var frames = Array.from(document.querySelectorAll('iframe'));
	var all = frames.map(function (frame) { return Array.from(frame.contentDocument.images); });
	all.flat().forEach(function (image) { image.loading = 'eager'; });
	await Promise.all(all.flat().map(function (image) { return image.decode().catch(function () {}); }));
	frames.forEach(function (frame) {
		var height = frame.contentDocument.documentElement.scrollHeight;
		frame.height = Math.min(height, ${LIMITS.height});
		if (height > ${LIMITS.height}) frame.previousElementSibling.textContent += ', the first ${LIMITS.height} of ' + height + ' px';
	});
	function drawn(image) {
		var canvas = document.createElement('canvas');
		canvas.width = Math.ceil(image.naturalWidth / 4);
		canvas.height = Math.ceil(image.naturalHeight / 4);
		var context = canvas.getContext('2d', { willReadFrequently: true });
		context.fillStyle = '#fff';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.imageSmoothingEnabled = false;
		context.drawImage(image, 0, 0, canvas.width, canvas.height);
		var data;
		try { data = context.getImageData(0, 0, canvas.width, canvas.height).data; } catch (error) { return 1; }
		var counts = new Map();
		var ground = 0;
		for (var at = 0; at < data.length; at += 4) {
			var colour = (data[at] << 16) | (data[at + 1] << 8) | data[at + 2];
			var count = (counts.get(colour) || 0) + 1;
			counts.set(colour, count);
			if (count > (counts.get(ground) || 0)) ground = colour;
		}
		var other = 0;
		counts.forEach(function (count, colour) {
			var far = Math.max(Math.abs((colour >> 16) - (ground >> 16)), Math.abs(((colour >> 8) & 255) - ((ground >> 8) & 255)), Math.abs((colour & 255) - (ground & 255)));
			if (far > ${BLANK.colour}) other += count;
		});
		return other / (data.length / 4);
	}
	var blank = all[0].findIndex(function (image) { return image.naturalWidth >= ${BLANK.width} && image.naturalHeight >= ${BLANK.height} && drawn(image) < ${BLANK.share}; });
	var found = all[0][blank];
	return { height: document.documentElement.scrollHeight, blank: found ? 'picture ' + (blank + 1) + ' (' + found.naturalWidth + ' x ' + found.naturalHeight + ')' : '' };
})()`;

type Message = Record<string, unknown>;
type Browser = { ask: (method: string, params?: object, session?: string) => Promise<Message>; close: () => Promise<void> };

function launch(path: string, home: string): Browser {
	const child = spawn(path, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${join(home, 'profile')}`, '--no-first-run', '--hide-scrollbars', '--force-color-profile=srgb', 'about:blank'], {
		env: { HOME: home, PATH: '/usr/bin:/bin' },
		stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
	});
	const [, , , input, output] = child.stdio as unknown as [null, null, null, Writable, Readable];
	const waiting = new Map<number, { resolve: (value: Message) => void; reject: (error: Error) => void }>();
	let ended: Error | undefined;
	const end = (error: Error) => {
		ended ??= error;
		for (const { reject } of waiting.values()) reject(ended);
		waiting.clear();
	};
	const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
	child.on('error', end);
	child.on('exit', (code, signal) => end(new Error(`${path} ended with ${signal ?? code}`)));
	input.on('error', end);
	let rest = Buffer.alloc(0);
	output.on('data', (chunk: Buffer) => {
		rest = Buffer.concat([rest, chunk]);
		for (let at = rest.indexOf(0); at !== -1; at = rest.indexOf(0)) {
			const message: unknown = JSON.parse(rest.toString('utf8', 0, at));
			rest = rest.subarray(at + 1);
			if (!isRecord(message) || !isNat(message.id)) continue;
			const { resolve, reject } = waiting.get(message.id) ?? {};
			waiting.delete(message.id);
			if (isRecord(message.result)) resolve?.(message.result);
			else reject?.(new Error(`${path} refused a command: ${JSON.stringify(message.error)}`));
		}
	});
	let last = 0;
	const ask: Browser['ask'] = (method, params = {}, session) =>
		new Promise((resolve, reject) => {
			if (ended) return reject(ended);
			const id = ++last;
			waiting.set(id, { resolve, reject });
			input.write(`${JSON.stringify({ id, method, params, ...(session !== undefined ? { sessionId: session } : {}) })}\0`);
		});
	return {
		ask,
		close: async () => {
			const kill = setTimeout(() => child.kill('SIGKILL'), 2_000);
			await ask('Browser.close').catch(() => {});
			await exited;
			clearTimeout(kill);
		},
	};
}

const isMeasure = (value: unknown): value is { height: number; blank: string } => isRecord(value) && isNat(value.height) && isString(value.blank);

async function photographer({ ask }: Browser): Promise<(file: string) => Promise<{ blank: string } | { png: Buffer }>> {
	const { targetId } = await ask('Target.createTarget', { url: 'about:blank' });
	const { sessionId } = await ask('Target.attachToTarget', { targetId, flatten: true });
	if (!isString(sessionId)) throw new Error('the browser opened no page');
	await ask('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 1_000, deviceScaleFactor: 1, mobile: false }, sessionId);
	return async (file) => {
		await ask('Page.navigate', { url: pathToFileURL(file).href }, sessionId);
		const { result } = await ask('Runtime.evaluate', { expression: MEASURE, awaitPromise: true, returnByValue: true }, sessionId);
		const measure = isRecord(result) ? result.value : undefined;
		if (!isMeasure(measure)) throw new Error('the browser measured no page');
		if (measure.blank !== '') return { blank: measure.blank };
		const { data } = await ask('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: WIDTH, height: measure.height, scale: 1 } }, sessionId);
		if (!isString(data)) throw new Error('the browser took no picture');
		return { png: Buffer.from(data, 'base64') };
	};
}

export async function shotsOf(prepared: PreparedView, browserPath: string): Promise<Shots> {
	const home = mkdtempSync(join(tmpdir(), 'telegram-agent-ui-browser-'));
	let browser: Browser | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const work = async (): Promise<Shots> => {
		const sheets = sheetsOf(prepared);
		if (sheets.length === 0) return { kind: 'ok', shots: [] };
		const photograph = await photographer((browser = launch(browserPath, home)));
		const taken: Buffer[] = [];
		for (const sheet of sheets) {
			const file = join(home, 'sheet.html');
			writeFileSync(file, sheetPage(sheet));
			const shot = await photograph(file);
			if ('blank' in shot) return { kind: 'blank', reason: `tab "${sheet.label}": ${shot.blank} shows one colour and almost nothing else. Open the picture, cut it again so that it shows the change, and put the view again` };
			if (sheet.shown) taken.push(shot.png);
		}
		if (taken.length === 0) return { kind: 'ok', shots: [] };
		const dir = mkdtempSync(join(tmpdir(), 'telegram-agent-ui-shots-'));
		const shots = taken.map((png, index) => {
			const path = join(dir, `${index + 1}.png`);
			writeFileSync(path, png);
			return path;
		});
		return { kind: 'ok', shots };
	};
	try {
		const late = new Promise<Shots>((resolve) => (timer = setTimeout(() => resolve({ kind: 'failed', reason: `${browserPath} took over ${LIMITS.ms / 1000} s` }), LIMITS.ms)));
		return await Promise.race([work(), late]);
	} catch (error) {
		return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
	} finally {
		clearTimeout(timer);
		await browser?.close();
		rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}
