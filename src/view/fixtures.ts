export { BOT, launchKey, memoryStorage, USER } from '../testing/views.ts';

export const ORIGIN = 'https://views.example.com';
export const UPLOAD_KEY = 'upload-key-0123456789abcdef';
export const MEDIA_KEY = 'media-key-0123456789abcdef';
export const ID = 'Zr8kQ2vT0mN4xW6yB1cD3e';

export function raw(text: string, body?: RequestInit['body']): Request {
	const split = text.search(/\n[ \t]*\n/);
	const head = (split === -1 ? text : text.slice(0, split)).trim().split('\n').map((line) => line.trim());
	const textBody = split === -1 ? '' : text.slice(text.indexOf('\n', split + 1) + 1);
	const [method = 'GET', target = '/'] = (head[0] ?? '').split(' ');
	const headers = new Headers();
	for (const line of head.slice(1)) {
		const colon = line.indexOf(':');
		headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
	}
	const sent = body ?? (textBody === '' ? undefined : textBody);
	return new Request(`https://${headers.get('Host')}${target}`, { method, headers, ...(sent !== undefined ? { body: sent, duplex: 'half' } : {}) });
}

export const MEDIA = {
	png: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 24 }, (_, index) => index)]),
	jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 28 }, (_, index) => index)]),
	mp4: Uint8Array.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, ...Array.from({ length: 20 }, (_, index) => index)]),
};
