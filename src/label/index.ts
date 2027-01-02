import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { ShapeError } from '../core/types.ts';
import { formatOf } from './format.ts';

export { pictureOrderIssue } from '../view/sizes.ts';

export type Label = { tag: string; title: string };

const TAG_MAX = 12;
const TITLE_MAX = 40;
const DRAWABLE: readonly (readonly [number, number])[] = [
	[0x20, 0x7e],
	[0xa1, 0xac],
	[0xae, 0xb6],
	[0xb8, 0x17f],
	[0x2010, 0x2013],
	[0x2015, 0x2015],
	[0x2018, 0x201f],
	[0x2026, 0x2026],
	[0x2039, 0x203a],
	[0x20ac, 0x20ac],
];
const pointOf = (char: string) => char.codePointAt(0) ?? 0;
const isDrawable = (char: string) => DRAWABLE.some(([from, to]) => pointOf(char) >= from && pointOf(char) <= to);
const named = (char: string) => {
	const point = `U+${pointOf(char).toString(16).toUpperCase().padStart(4, '0')}`;
	return /[\p{C}\p{Z}]/u.test(char) ? point : `"${char}" (${point})`;
};

export function parseLabel(label: string): Label {
	const text = label.normalize('NFC');
	const split = text.indexOf(': ');
	const tag = (split === -1 ? text : text.slice(0, split)).trim();
	const title = split === -1 ? '' : text.slice(split + 2).trim();
	const refuse = (problem: string) => new ShapeError(`the label "${text}" ${problem}`);
	if (!tag) throw refuse('has no tag: write <tag> or <tag>: <title>, such as "A: Compact"');
	if (tag.includes(':')) throw refuse('has a ":" in its tag: separate tag and title with ": ", such as "A: Compact"');
	const tagLength = [...tag].length;
	if (tagLength > TAG_MAX) throw refuse(`has a tag of ${tagLength} characters, more than ${TAG_MAX}: shorten it, or move words into the title after ": "`);
	const titleLength = [...title].length;
	if (titleLength > TITLE_MAX) throw refuse(`has a title of ${titleLength} characters, more than ${TITLE_MAX}: shorten it`);
	const foreign = [...text].find((char) => !isDrawable(char));
	if (foreign !== undefined) throw refuse(`holds ${named(foreign)}, which its font lacks: remove or replace it`);
	return { tag, title };
}

const GREY = '#5F6368';
const GREEN = '#1E8E3E';
const NAMED = new Map([...['Before', 'Old', 'Vorher', 'Alt', 'Heute'].map((tag) => [tag, GREY] as const), ...['After', 'New', 'Nachher', 'Neu'].map((tag) => [tag, GREEN] as const)]);
const VARIANTS = ['#1A73E8', '#E8710A', '#9334E6', '#D01884', '#12858A'];

function bandColor(tag: string): string {
	const last = tag.slice(-1);
	return NAMED.get(tag) ?? VARIANTS[Math.max('ABCDE'.indexOf(last), '12345'.indexOf(last))] ?? GREY;
}

const FAMILY = 'Label Sans';
const SOURCE = new URL('../../src/label/', import.meta.url);

type Owned = { free(): void };
function using<T extends Owned, R>(owned: T, use: (owned: T) => R): R {
	try {
		return use(owned);
	} finally {
		owned.free();
	}
}

type Renderer = { widthOf(svg: string): number; render(svg: string): { pixels: Uint8Array; png: Uint8Array } };

async function load(): Promise<Renderer> {
	const [{ initWasm, Resvg }, wasm, ...fontBuffers] = await Promise.all([
		import('@resvg/resvg-wasm'),
		readFile(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')),
		readFile(new URL('label-sans-regular.ttf', SOURCE)),
		readFile(new URL('label-sans-bold.ttf', SOURCE)),
	]);
	await initWasm(wasm);
	const parse = (svg: string) => new Resvg(svg, { font: { fontBuffers, defaultFontFamily: FAMILY } });
	return {
		widthOf: (svg) =>
			using(parse(svg), (tree) => {
				const box = tree.getBBox();
				return box ? using(box, ({ width }) => width) : 0;
			}),
		render: (svg) => using(parse(svg), (tree) => using(tree.render(), (image) => ({ pixels: image.pixels, png: image.asPng() }))),
	};
}
let loading: Promise<Renderer> | undefined;

const VIEW = { single: { width: 300, height: 420 }, album: { width: 200, height: 300 } } as const;
const TEXT_PT = 14;
const BAND = 1.9;
const BAND_SHARE = 0.25;
const TAG = 1.2;
const MAX_RATIO = 1.4;
const MAX_SIDE = 2560;
const LAYOUT_ROUNDS = 8;
const INPUT = { side: 50_000, pixels: 100_000_000 } as const;

function layout(w: number, h: number, view: { width: number; height: number }): { width: number; height: number; font: number; band: number } {
	let width = w;
	let font = 0;
	for (let round = 0; round < LAYOUT_ROUNDS; round++) {
		const band = Math.round(font * BAND);
		const pixelsPerPoint = Math.max(1, width / view.width, (h + band) / view.height);
		font = Math.max(TEXT_PT, Math.min(Math.round(TEXT_PT * pixelsPerPoint), Math.floor((h * BAND_SHARE) / BAND)));
		width = Math.max(w, Math.ceil((h + Math.round(font * BAND)) / MAX_RATIO));
	}
	const band = Math.round(font * BAND);
	return { width, height: h + band, font, band };
}

const SVG = 'http://www.w3.org/2000/svg';
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const textElement = (text: string, at: { x: number; y: number; size: number; bold: boolean }) =>
	`<text x="${at.x}" y="${at.y}" font-family="${FAMILY}"${at.bold ? ' font-weight="bold"' : ''} font-size="${at.size}" fill="#FFFFFF">${escape(text)}</text>`;

const textWidth = ({ widthOf }: Renderer, text: string, size: number, bold: boolean) =>
	widthOf(`<svg xmlns="${SVG}" width="${Math.ceil(size * 60)}" height="${Math.ceil(size * 2)}">${textElement(text, { x: 0, y: size * 1.5, size, bold })}</svg>`);

function columnFill({ render }: Renderer, href: string, { width, height }: { width: number; height: number }, x: number): string {
	const { pixels } = render(`<svg xmlns="${SVG}" width="1" height="${height}"><image href="${href}" x="${-x}" y="0" width="${width}" height="${height}"/></svg>`);
	const sums = [0, 0, 0, 0];
	for (const [index, value] of pixels.entries()) sums[index % 4] = (sums[index % 4] ?? 0) + value;
	const alpha = sums[3] ?? 0;
	if (alpha === 0) return 'fill="none"';
	const hex = sums.slice(0, 3).map((sum) => Math.round((sum / alpha) * 255).toString(16).padStart(2, '0'));
	const full = 255 * height;
	return `fill="#${hex.join('')}"${alpha < full ? ` fill-opacity="${(alpha / full).toFixed(3)}"` : ''}`;
}

function isVisible(pixels: Uint8Array, width: number, area: { left: number; right: number; bottom: number }): boolean {
	for (let y = 0; y < area.bottom; y++) for (let x = area.left; x < area.right; x++) if (pixels[(y * width + x) * 4 + 3]) return true;
	return false;
}

function draw(renderer: Renderer, href: string, image: { width: number; height: number }, label: Label, album: boolean): Uint8Array | undefined {
	const { width: w, height: h } = image;
	const fitted = layout(w, h, album ? VIEW.album : VIEW.single);
	const { height, font: size, band } = fitted;
	const pad = Math.round(size * 0.75);
	const y = h + band / 2 + size * 0.36;
	const tagSize = Math.round(size * TAG);
	const tagEnd = pad + textWidth(renderer, label.tag, tagSize, true);
	const titleX = tagEnd + size * 0.6;
	const textEnd = label.title ? titleX + textWidth(renderer, label.title, size, false) : tagEnd;
	const width = Math.max(fitted.width, Math.ceil(textEnd + pad));
	const left = Math.floor((width - w) / 2);
	const right = left + w;

	const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
	const outHeight = Math.round(height * scale);
	const outWidth = Math.max(Math.round(width * scale), Math.ceil(outHeight / MAX_RATIO));
	const parts = [
		...(left > 0 ? [`<rect x="0" y="0" width="${left}" height="${h}" ${columnFill(renderer, href, image, 0)}/>`] : []),
		...(right < width ? [`<rect x="${right}" y="0" width="${width - right}" height="${h}" ${columnFill(renderer, href, image, w - 1)}/>`] : []),
		`<image href="${href}" x="${left}" y="0" width="${w}" height="${h}"/>`,
		`<rect x="0" y="${h}" width="${width}" height="${band}" fill="${bandColor(label.tag)}"/>`,
		textElement(label.tag, { x: pad, y, size: tagSize, bold: true }),
		...(label.title ? [textElement(label.title, { x: titleX, y, size, bold: false })] : []),
	];
	const { pixels, png } = renderer.render(`<svg xmlns="${SVG}" width="${outWidth}" height="${outHeight}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${parts.join('')}</svg>`);
	const start = Math.ceil((left * outWidth) / width);
	const area = { left: start, right: Math.max(start + 1, Math.floor((right * outWidth) / width)), bottom: Math.max(1, Math.floor((h * outHeight) / height)) };
	return isVisible(pixels, outWidth, area) ? png : undefined;
}

export async function labelImage(input: Uint8Array, label: Label, options: { album?: boolean } = {}): Promise<Uint8Array<ArrayBuffer>> {
	const format = formatOf(input);
	if (!format) throw new ShapeError('a label goes below a PNG or JPEG picture, and this file is neither: convert it to .png first');
	const { mime, width, height, orientation = 1 } = format;
	if (Math.min(width, height) < 1 || Math.max(width, height) > INPUT.side || width * height > INPUT.pixels) {
		throw new ShapeError(`a label goes below a picture of 1 to ${INPUT.side} px per side and at most ${INPUT.pixels / 1e6} megapixels, and this one has ${width} x ${height} px: scale it first`);
	}
	if (orientation !== 1) throw new ShapeError(`the JPEG has the EXIF orientation ${orientation}, which a label does not apply: export it as .png with the rotation applied first`);
	loading ??= load();
	const png = draw(await loading, `data:${mime};base64,${Buffer.from(input).toString('base64')}`, format, label, options.album === true);
	if (!png) throw new ShapeError('the picture shows nothing once it is drawn, so it is damaged or fully transparent: convert it to .png first');
	return new Uint8Array(png);
}
