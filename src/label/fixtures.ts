import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export type Color = readonly [number, number, number, number?];

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Uint8Array): Buffer {
	const out = Buffer.alloc(data.length + 12);
	out.writeUInt32BE(data.length);
	out.write(type, 4, 'latin1');
	out.set(data, 8);
	out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
	return out;
}

export function picture(width: number, height: number, paint: (x: number, y: number) => Color = () => [245, 246, 248]): Buffer {
	const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]);
	header.writeUInt32BE(width);
	header.writeUInt32BE(height, 4);
	const rows = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const [red, green, blue, alpha = 255] = paint(x, y);
			rows.set([red, green, blue, alpha], y * (width * 4 + 1) + 1 + x * 4);
		}
	}
	return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const paeth = (left: number, up: number, corner: number) => {
	const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
	return a <= b && a <= c ? left : b <= c ? up : corner;
};

export function decoded(bytes: Uint8Array) {
	const png = Buffer.from(bytes);
	if (!png.subarray(0, 8).equals(SIGNATURE) || png[24] !== 8 || (png[25] !== 6 && png[25] !== 2)) throw new Error('the picture is no PNG of 8-bit RGB or RGBA');
	const channels = png[25] === 6 ? 4 : 3;
	const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
	const data: Buffer[] = [];
	for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
	const rows = inflateSync(Buffer.concat(data));
	const stride = width * channels;
	const pixels = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y++) {
		const filter = rows[y * (stride + 1)];
		for (let x = 0; x < stride; x++) {
			const at = y * stride + x;
			const left = x < channels ? 0 : (pixels[at - channels] ?? 0);
			const up = y === 0 ? 0 : (pixels[at - stride] ?? 0);
			const corner = x < channels || y === 0 ? 0 : (pixels[at - stride - channels] ?? 0);
			const predicted = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, corner) : 0;
			pixels[at] = (rows[y * (stride + 1) + 1 + x] ?? 0) + predicted;
		}
	}
	const at = (x: number, y: number) => `#${pixels.toString('hex', y * stride + x * channels, y * stride + x * channels + 3).toUpperCase()}`;
	return { width, height, at, corner: at(width - 1, height - 1) };
}

export const photo = (type: 'jpg' | 'webp') => readFileSync(join(import.meta.dir, 'testdata', `photo.${type}`));

export function turnedPhoto(orientation: number): Buffer {
	const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
	const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(tiff)]);
	const jpeg = photo('jpg');
	return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, payload.length + 2]), payload, jpeg.subarray(2)]);
}
