export const WATCH_PROTOCOL = 'telegram-agent-ui.answers';
export const WATCH_PATH = '/api/answers/watch';

export async function watchTicket(uploadKey: string): Promise<string> {
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(uploadKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(WATCH_PATH))).reduce((text, byte) => text + byte.toString(16).padStart(2, '0'), '');
}
