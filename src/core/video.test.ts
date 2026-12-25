import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { Publishable } from './types.ts';
import { videoShape } from './video.ts';

const sample = (name: string) => Bun.file(join(import.meta.dir, 'testdata', name)).bytes();

function file(bytes: Uint8Array<ArrayBuffer>, chunk = 7): Publishable {
	const stream = () =>
		new ReadableStream<Uint8Array>({
			start(controller) {
				for (let at = 0; at < bytes.length; at += chunk) controller.enqueue(bytes.slice(at, at + chunk));
				controller.close();
			},
		});
	return { path: '/p/run.mp4', type: 'video/mp4', size: bytes.length, stream, bytes: async () => bytes, close: async () => {} };
}

test.each([
	['plain.mp4', { width: 96, height: 60, duration: 3 }],
	['late.mp4', { width: 96, height: 60, duration: 3 }],
	['turned.mp4', { width: 60, height: 96, duration: 3 }],
	['wide.mp4', { width: 128, height: 60, duration: 3 }],
	['tracks.mp4', { width: 96, height: 60, duration: 3 }],
	['fragments.mp4', { width: 96, height: 60 }],
])('%s has the shape a player shows', async (name, shape) => {
	expect(await videoShape(file(await sample(name)))).toEqual(shape);
});

test('a file that is no MP4, one cut off and one with sound alone have no shape', async () => {
	const whole = await sample('late.mp4');
	const sound = await sample('tracks.mp4');
	const text = Buffer.from(sound).toString('latin1').replaceAll('vide', 'soun');
	for (const bytes of [Uint8Array.from([1, 2, 3]), whole.slice(0, -20), new TextEncoder().encode('GIF89a, and then no box at all'), Uint8Array.from(Buffer.from(text, 'latin1'))]) {
		expect(await videoShape(file(bytes))).toBeUndefined();
	}
});

test('a box with a 64-bit size before the header is passed over', async () => {
	const head = new DataView(new ArrayBuffer(20));
	head.setUint32(0, 1);
	new Uint8Array(head.buffer).set(new TextEncoder().encode('mdat'), 4);
	head.setBigUint64(8, 20n);
	expect(await videoShape(file(Uint8Array.from([...new Uint8Array(head.buffer), ...(await sample('late.mp4'))])))).toEqual({ width: 96, height: 60, duration: 3 });
});
