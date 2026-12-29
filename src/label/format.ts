export type Format = { mime: 'image/png' | 'image/jpeg'; width: number; height: number; orientation?: number };

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];
const TIFF = EXIF.length;
const ORIENTATION = 0x0112;
const NO_FRAME = new Set([0xc4, 0xc8, 0xcc]);
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && !NO_FRAME.has(marker);

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function formatOf(bytes: Uint8Array): Format | undefined {
	const view = viewOf(bytes);
	if (bytes.length >= 24 && PNG.every((byte, index) => bytes[index] === byte)) return { mime: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
	return bytes[0] === 0xff && bytes[1] === 0xd8 ? jpegFormat(bytes, view) : undefined;
}

function jpegFormat(bytes: Uint8Array, view: DataView): Format | undefined {
	let orientation: number | undefined;
	let at = 2;
	while (at + 9 < bytes.length) {
		if (bytes[at] !== 0xff) return undefined;
		const marker = view.getUint8(at + 1);
		if (marker === 0xff) {
			at += 1;
			continue;
		}
		const length = view.getUint16(at + 2);
		if (isFrame(marker)) return { mime: 'image/jpeg', width: view.getUint16(at + 7), height: view.getUint16(at + 5), ...(orientation !== undefined ? { orientation } : {}) };
		if (marker === 0xe1) orientation ??= exifOrientation(viewOf(bytes.subarray(at + 4, at + 2 + length)));
		at += 2 + length;
	}
	return undefined;
}

function exifOrientation(segment: DataView): number | undefined {
	if (segment.byteLength < 14 || !EXIF.every((byte, index) => segment.getUint8(index) === byte)) return undefined;
	const order = segment.getUint16(TIFF);
	if (order !== 0x4949 && order !== 0x4d4d) return undefined;
	const little = order === 0x4949;
	const directory = TIFF + segment.getUint32(TIFF + 4, little);
	if (directory + 2 > segment.byteLength) return undefined;
	const entries = segment.getUint16(directory, little);
	for (let index = 0; index < entries; index++) {
		const entry = directory + 2 + index * 12;
		if (entry + 12 > segment.byteLength) return undefined;
		if (segment.getUint16(entry, little) === ORIENTATION) return segment.getUint16(entry + 8, little);
	}
	return undefined;
}
