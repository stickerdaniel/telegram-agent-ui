import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { ShapeError } from '../core/types.ts';
import { decoded, photo, picture, turnedPhoto } from './fixtures.ts';
import { labelImage, parseLabel } from './index.ts';

setDefaultTimeout(60_000);

const GREY = '#5F6368';
const GREEN = '#1E8E3E';
const BLUE = '#1A73E8';
const ORANGE = '#E8710A';
const GROUND = '#F5F6F8';

const labelled = async (input: Uint8Array, label: string, options?: { album?: boolean }) => decoded(await labelImage(input, parseLabel(label), options));

describe('labelImage', () => {
	test('adds the band below the picture and keeps every pixel of the picture', async () => {
		const out = await labelled(
			picture(400, 200, (x, y) => [x % 256, y, 90]),
			'Before: Header',
		);
		expect(out.width).toBe(400);
		expect(out.height).toBeGreaterThan(200);
		const wrong: string[] = [];
		for (let y = 0; y < 200; y++) for (let x = 0; x < 400; x++) if (out.at(x, y) !== `#${Buffer.from([x % 256, y, 90]).toString('hex').toUpperCase()}`) wrong.push(`${x},${y}`);
		expect(wrong).toEqual([]);
		for (const y of [200, out.height - 1]) expect([out.at(0, y), out.at(399, y)]).toEqual([GREY, GREY]);
	});

	test.each([
		['Before', GREY],
		['Vorher', GREY],
		['After', GREEN],
		['Neu', GREEN],
		['A', BLUE],
		['Look 2', ORANGE],
		['C', '#9334E6'],
		['4', '#D01884'],
		['Variant E', '#12858A'],
		['Draft', GREY],
		['constructor', GREY],
	])('draws the band of the tag %s in %s', async (tag, color) => {
		expect((await labelled(picture(300, 200), tag)).corner).toBe(color);
	});

	test('widens a tall picture with the mean colour of each edge, so that the band clears the buttons of the full-screen viewer', async () => {
		const out = await labelled(
			picture(780, 1481, (x, y) => (x === 0 ? (y < 741 ? [0, 0, 0] : [255, 255, 255]) : x === 779 ? [64, 80, 96] : [245, 246, 248])),
			'A: Decision first',
		);
		expect(out.height / out.width).toBeLessThanOrEqual(1.4);
		expect([out.at(0, 10), out.at(out.width - 1, 10), out.corner]).toEqual(['#7F7F7F', '#405060', BLUE]);
	});

	test('scales a large picture down to a long side of 2,560 px', async () => {
		const out = await labelled(picture(2600, 400), 'New');
		expect(Math.max(out.width, out.height)).toBe(2560);
		expect(out.corner).toBe(GREEN);
	});

	test('keeps the band of a flat picture at a quarter of its height at most', async () => {
		const out = await labelled(picture(2560, 258), 'A: 25 %');
		expect([out.width, out.at(0, 257), out.at(0, 258)]).toEqual([2560, GROUND, BLUE]);
		expect(out.height - 258).toBeLessThanOrEqual(65);
	});

	test('draws a higher band for an album, which Telegram shows smaller', async () => {
		const input = picture(1200, 800);
		expect((await labelled(input, 'A', { album: true })).height).toBeGreaterThan((await labelled(input, 'A')).height);
	});

	test('widens a small picture until tag and title fit, and shows both', async () => {
		const input = picture(64, 64);
		const white = ({ width, height, at }: Awaited<ReturnType<typeof labelled>>) => {
			let count = 0;
			for (let y = 64; y < height; y++) for (let x = 0; x < width; x++) if (at(x, y) === '#FFFFFF') count++;
			return count;
		};
		const [bare, titled] = [await labelled(input, 'Before'), await labelled(input, 'Before: Logo')];
		expect(titled.width).toBeGreaterThan(bare.width);
		expect(white(bare)).toBeGreaterThan(0);
		expect(white(titled)).toBeGreaterThan(white(bare));
	});

	test('draws a JPEG, also one whose EXIF orientation is 1', async () => {
		for (const input of [photo('jpg'), turnedPhoto(1)]) expect((await labelled(input, 'B')).corner).toBe(ORANGE);
	});

	test('draws a transparent picture with one visible pixel', async () => {
		const out = await labelled(
			picture(400, 200, (x, y) => (x === 200 && y === 100 ? [255, 0, 0] : [0, 0, 0, 0])),
			'A',
		);
		expect([out.at(200, 100), out.corner]).toEqual(['#FF0000', BLUE]);
	});

	test('has a glyph in the tag and in the title for every character a label may hold', async () => {
		const input = picture(32, 32);
		const image = async (tag: string, title: string) => Buffer.from(await labelImage(input, { tag, title })).toString('base64');
		const missing = [await image('\u754c', ''), await image('A', '\u754c')];
		const allowed = Array.from({ length: 0x3000 - 0x21 }, (_, index) => String.fromCodePoint(0x21 + index)).filter((char) => {
			try {
				return parseLabel(`A: x${char}`).title.includes(char);
			} catch {
				return false;
			}
		});
		expect(allowed).toEqual(expect.arrayContaining([...'Aäßſ–„“…€']));
		const without: string[] = [];
		for (const char of allowed) if ((await image(char, '')) === missing[0] || (await image('A', char)) === missing[1]) without.push(char);
		expect(without).toEqual([]);
	});

	const claiming = (width: number, height: number) => {
		const bytes = picture(1, 1);
		bytes.writeUInt32BE(width, 16);
		bytes.writeUInt32BE(height, 20);
		return bytes;
	};
	test.each([
		['a WebP', () => photo('webp'), 'this file is neither: convert it to .png first'],
		['a file that is no picture', () => Buffer.from('not a picture'), 'this file is neither: convert it to .png first'],
		['a truncated PNG', () => picture(400, 200).subarray(0, 64), 'damaged or fully transparent'],
		['a fully transparent PNG', () => picture(300, 200, () => [0, 0, 0, 0]), 'damaged or fully transparent'],
		['a PNG of too many pixels', () => claiming(10_001, 10_000), 'this one has 10001 x 10000 px: scale it first'],
		['a PNG with too long a side', () => claiming(1, 50_001), 'this one has 1 x 50001 px: scale it first'],
		['a PNG without a width', () => claiming(0, 200), 'this one has 0 x 200 px'],
		['a JPEG that EXIF rotates', () => turnedPhoto(6), 'EXIF orientation 6'],
	])('refuses %s, and draws the next picture', async (_, input, message) => {
		const refused = labelImage(input(), parseLabel('A'));
		await expect(refused).rejects.toBeInstanceOf(ShapeError);
		await expect(refused).rejects.toThrow(message);
		expect((await labelled(picture(300, 200), 'A')).corner).toBe(BLUE);
	});
});

describe('parseLabel', () => {
	test('splits the tag from the title at the first ": ", and composes its characters', () => {
		expect(parseLabel('Before')).toEqual({ tag: 'Before', title: '' });
		expect(parseLabel('A: Compact: 3 rows')).toEqual({ tag: 'A', title: 'Compact: 3 rows' });
		expect(parseLabel('B: U\u0308bersicht')).toEqual({ tag: 'B', title: '\u00dcbersicht' });
		expect(parseLabel(`${'x'.repeat(12)}: ${'y'.repeat(40)}`)).toEqual({ tag: 'x'.repeat(12), title: 'y'.repeat(40) });
	});

	test.each([
		['', 'has no tag'],
		[': Title', 'has no tag'],
		['A:Compact', 'has a ":" in its tag'],
		['Thirteenchars: x', 'has a tag of 13 characters, more than 12'],
		[`A: ${'x'.repeat(41)}`, 'has a title of 41 characters, more than 40'],
		['A: Hot \u{1f525}', 'holds "\u{1f525}" (U+1F525)'],
		['A: \u754c', 'holds "\u754c" (U+754C)'],
		['A: Com\tpact', 'holds U+0009'],
	])('refuses %j', (label, message) => {
		expect(() => parseLabel(label)).toThrow(ShapeError);
		expect(() => parseLabel(label)).toThrow(message);
	});
});
