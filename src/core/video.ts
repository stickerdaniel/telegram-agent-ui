import type { Publishable } from './types.ts';

export type VideoShape = { width: number; height: number; duration?: number };

const BOX = 8;
const TKHD = 84;
const nameAt = (view: DataView, at: number) => String.fromCharCode(...[0, 1, 2, 3].map((index) => view.getUint8(at + index)));

function* boxes(view: DataView): Generator<{ type: string; body: DataView }> {
	for (let at = 0; at + BOX <= view.byteLength; ) {
		const size = view.getUint32(at);
		if (size < BOX || at + size > view.byteLength) return;
		yield { type: nameAt(view, at + 4), body: new DataView(view.buffer, view.byteOffset + at + BOX, size - BOX) };
		at += size;
	}
}

function child(view: DataView | undefined, type: string, least = 0): DataView | undefined {
	if (view) for (const box of boxes(view)) if (box.type === type && box.body.byteLength >= least) return box.body;
	return undefined;
}

async function moovOf(file: Publishable): Promise<DataView | undefined> {
	const reader = file.stream().getReader();
	let held: Uint8Array = new Uint8Array(0);
	async function pull(count: number, use?: (part: Uint8Array, at: number) => void): Promise<boolean> {
		for (let at = 0; at < count; ) {
			if (held.length === 0) {
				const { done, value } = await reader.read();
				if (done) return false;
				held = value;
			}
			const part = held.subarray(0, count - at);
			use?.(part, at);
			at += part.length;
			held = held.subarray(part.length);
		}
		return true;
	}
	async function take(count: number): Promise<DataView | undefined> {
		const taken = new Uint8Array(count);
		return (await pull(count, (part, at) => taken.set(part, at))) ? new DataView(taken.buffer) : undefined;
	}
	try {
		for (;;) {
			const head = await take(BOX);
			if (!head) return undefined;
			const long = head.getUint32(0) === 1 ? await take(8) : undefined;
			const size = long ? Number(long.getBigUint64(0)) - 2 * BOX : head.getUint32(0) - BOX;
			if (size < 0 || size > file.size) return undefined;
			if (nameAt(head, 4) === 'moov') return await take(size);
			if (!(await pull(size))) return undefined;
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
}

function frameOf(track: DataView): { width: number; height: number } | undefined {
	const header = child(track, 'tkhd', TKHD);
	const handler = child(child(track, 'mdia'), 'hdlr', 12);
	if (!header || !handler || nameAt(handler, 8) !== 'vide') return undefined;
	const matrix = header.byteLength - 44;
	const turned = Math.abs(header.getInt32(matrix + 4)) > Math.abs(header.getInt32(matrix));
	const [width, height] = [matrix + 36, matrix + 40].map((at) => Math.round(header.getUint32(at) / 0x10000)) as [number, number];
	if (width === 0 || height === 0) return undefined;
	return turned ? { width: height, height: width } : { width, height };
}

function secondsOf(moov: DataView): number | undefined {
	const header = child(moov, 'mvhd', 20);
	if (!header) return undefined;
	const long = header.getUint8(0) === 1;
	if (long && header.byteLength < 32) return undefined;
	const length = long ? Number(header.getBigUint64(24)) : header.getUint32(16);
	const seconds = length / header.getUint32(long ? 20 : 12);
	return length > 0 && length < (long ? 2 ** 63 : 0xffffffff) && Number.isFinite(seconds) ? Math.max(1, Math.round(seconds)) : undefined;
}

export async function videoShape(file: Publishable): Promise<VideoShape | undefined> {
	const moov = await moovOf(file);
	if (!moov) return undefined;
	for (const { type, body } of boxes(moov)) {
		const frame = type === 'trak' ? frameOf(body) : undefined;
		if (!frame) continue;
		const duration = secondsOf(moov);
		return { ...frame, ...(duration !== undefined ? { duration } : {}) };
	}
	return undefined;
}
