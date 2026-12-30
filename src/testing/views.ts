import { bytesMedia, type ViewStorage } from '../view/handler.ts';

export const BOT = '222';
export const USER = 111;

type Entry = { value: Uint8Array; type?: string; expiresAt: number };

export function memoryStorage(options: { hidden?: (key: string, read: number) => boolean; unlisted?: (key: string, list: number) => boolean; latency?: number } = {}) {
	const entries = new Map<string, Entry>();
	const reads = new Map<string, number>();
	const writes: string[] = [];
	let lists = 0;
	async function read(key: string) {
		const count = (reads.get(key) ?? 0) + 1;
		reads.set(key, count);
		if (options.latency) await new Promise((resolve) => setTimeout(resolve, options.latency));
		return options.hidden?.(key, count) ? undefined : entries.get(key);
	}
	const storage: ViewStorage = {
		async list(prefix) {
			const count = ++lists;
			return [...entries.keys()].filter((key) => key.startsWith(prefix) && !options.unlisted?.(key, count)).sort();
		},
		async get(key) {
			const entry = await read(key);
			return entry && { value: entry.value.slice(), ...(entry.type !== undefined ? { type: entry.type } : {}) };
		},
		async open(key) {
			const entry = await read(key);
			return entry && bytesMedia(entry.value.slice(), entry.type);
		},
		async put(key, value, { expiresAt, type }) {
			writes.push(`put ${key}`);
			entries.set(key, { value: value.slice(), expiresAt, ...(type !== undefined ? { type } : {}) });
		},
		async delete(key) {
			writes.push(`delete ${key}`);
			entries.delete(key);
		},
	};
	const snapshot = () => JSON.stringify([...entries].map(([key, entry]) => [key, [...entry.value], entry.type, entry.expiresAt]));
	return { storage, entries, reads, writes, snapshot };
}

const bytes64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64url');

export async function launchKey() {
	const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
	if (!('privateKey' in pair)) throw new Error('Ed25519 makes a key pair');
	const hex = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('hex');
	const launch = async (opts: { authDate?: number; userId?: number; botId?: string; start?: string; name?: string } = {}) => {
		const authDate = opts.authDate ?? Math.floor(Date.now() / 1000);
		const user = `{"id":${opts.userId ?? USER},"first_name":${JSON.stringify(opts.name ?? 'Dana')},"last_name":"S","language_code":"de","allows_write_to_pm":true,"photo_url":"https:\\/\\/t.me\\/i\\/userpic\\/320\\/d.svg"}`;
		const type = opts.start === undefined ? 'private' : 'supergroup';
		const check = `${opts.botId ?? BOT}:WebAppData\nauth_date=${authDate}\nchat_instance=-4790311827741290843\nchat_type=${type}${opts.start === undefined ? '' : `\nstart_param=${opts.start}`}\nuser=${user}`;
		const signature = bytes64(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new TextEncoder().encode(check)));
		return `user=${encodeURIComponent(user)}&chat_instance=-4790311827741290843&chat_type=${type}${opts.start === undefined ? '' : `&start_param=${opts.start}`}&auth_date=${authDate}&signature=${signature}&hash=0c4f8e1d`;
	};
	return { hex, launch };
}
