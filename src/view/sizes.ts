export type Size = { width: number; height: number };

const text = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

function jpegSize(view: DataView): Size | undefined {
	let at = 2;
	while (view.getUint8(at) === 0xff) {
		const marker = view.getUint8(at + 1);
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
		at += 2 + view.getUint16(at + 2);
	}
	return undefined;
}

function webpSize(bytes: Uint8Array, view: DataView): Size | undefined {
	const chunk = text(bytes, 12, 4);
	if (chunk === 'VP8 ') return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
	if (chunk === 'VP8L') {
		const packed = view.getUint32(21, true);
		return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
	}
	if (chunk === 'VP8X') return { width: (view.getUint32(24, true) & 0xffffff) + 1, height: (view.getUint32(26, true) >>> 8) + 1 };
	return undefined;
}

function imageSize(bytes: Uint8Array): Size | undefined {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	try {
		if (text(bytes, 1, 3) === 'PNG') return { width: view.getUint32(16), height: view.getUint32(20) };
		if (text(bytes, 0, 3) === 'GIF') return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
		if (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') return webpSize(bytes, view);
		if (view.getUint16(0) === 0xffd8) return jpegSize(view);
	} catch (error) {
		if (!(error instanceof RangeError)) throw error;
	}
	return undefined;
}

const isPhone = ({ width, height }: Size) => height >= width * 1.9 && (width < 1000 || (width <= 1320 && width % 3 === 0));
const isDesktop = (size: Size) => size.width >= 1000 && !isPhone(size);

function orderIssue(sizes: readonly Size[]): string | undefined {
	const phone = sizes.findIndex(isPhone);
	const desktop = sizes.findIndex(isDesktop);
	const [first, second] = [sizes[phone], sizes[desktop]];
	if (!first || !second || desktop < phone) return undefined;
	return `a phone picture (${first.width} x ${first.height}) stands before the first desktop picture (${second.width} x ${second.height}). Put the desktop pictures first and the phone pictures after them`;
}

export const pictureOrderIssue = (pictures: readonly Uint8Array[]): string | undefined => orderIssue(pictures.flatMap((bytes) => imageSize(bytes) ?? []));
