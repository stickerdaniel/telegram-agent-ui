import { isNat, isRecord } from '../core/check.ts';
import type { ViewStorage } from '../view/handler.ts';

type Socket = { send(text: string): void; close(code: number, reason: string): void };
type Kept = { value: Uint8Array<ArrayBuffer>; expiresAt: number };
type InboxState = {
	storage: {
		get(key: string): Promise<unknown>;
		put(key: string, value: Kept): Promise<void>;
		delete(key: string): Promise<boolean>;
		list(options: { prefix: string }): Promise<Map<string, unknown>>;
		getAlarm(): Promise<number | null>;
		setAlarm(at: number): Promise<void>;
	};
	acceptWebSocket(socket: Socket): void;
	getWebSockets(): Socket[];
	setWebSocketAutoResponse(pair: object): void;
};
declare const WebSocketPair: new () => { 0: Socket; 1: Socket };
declare const WebSocketRequestResponsePair: new (request: string, response: string) => object;

const PREFIX = 'a:';
const expiryOf = (kept: unknown): number => (isRecord(kept) && isNat(kept.expiresAt) ? kept.expiresAt : 0);

export class ChoiceInbox {
	readonly #state: InboxState;

	constructor(state: InboxState) {
		this.#state = state;
		state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
	}

	async fetch(request: Request): Promise<Response> {
		const { pathname, searchParams } = new URL(request.url);
		const { storage } = this.#state;
		const key = searchParams.get('key') ?? '';
		if (pathname === '/watch') return this.#attach();
		if (pathname === '/list') {
			const now = Date.now();
			return Response.json([...(await storage.list({ prefix: key }))].flatMap(([name, kept]) => (expiryOf(kept) > now ? [name] : [])));
		}
		if (request.method === 'PUT') return this.#keep(key, { value: new Uint8Array(await request.arrayBuffer()), expiresAt: Number(searchParams.get('expires')) });
		if (request.method === 'DELETE') return Response.json(await storage.delete(key));
		const kept = await storage.get(key);
		return isRecord(kept) && kept.value instanceof Uint8Array ? new Response(new Uint8Array(kept.value)) : new Response(null, { status: 404 });
	}

	async alarm(): Promise<void> {
		const { storage } = this.#state;
		const now = Date.now();
		const ends: number[] = [];
		for (const [key, kept] of await storage.list({ prefix: PREFIX })) {
			const end = expiryOf(kept);
			if (end <= now) await storage.delete(key);
			else ends.push(end);
		}
		if (ends.length > 0) await storage.setAlarm(Math.min(...ends));
	}

	webSocketClose(socket: Socket): void {
		socket.close(1000, 'closed');
	}

	async #keep(key: string, kept: Kept): Promise<Response> {
		const { storage } = this.#state;
		await storage.put(key, kept);
		const alarm = await storage.getAlarm();
		if (alarm === null || alarm > kept.expiresAt) await storage.setAlarm(kept.expiresAt);
		for (const socket of this.#state.getWebSockets()) socket.send('choice');
		return Response.json(true);
	}

	#attach(): Response {
		const pair = new WebSocketPair();
		this.#state.acceptWebSocket(pair[1]);
		const upgrade: ResponseInit & { webSocket: Socket } = { status: 101, webSocket: pair[0] };
		return new Response(null, upgrade);
	}
}

export type Inbox = (request: Request) => Promise<Response>;

export function inboxStorage(kv: ViewStorage, inbox: Inbox): ViewStorage {
	const ask = async (path: string, query: Record<string, string>, init: RequestInit = {}) => {
		const response = await inbox(new Request(`https://inbox${path}?${new URLSearchParams(query)}`, init));
		if (!response.ok && response.status !== 404) throw new Error(`the choice inbox answered HTTP ${response.status}`);
		return response;
	};
	return {
		open: kv.open,
		async get(key) {
			if (!key.startsWith(PREFIX)) return kv.get(key);
			const response = await ask('/value', { key });
			return response.ok ? { value: new Uint8Array(await response.arrayBuffer()) } : kv.get(key);
		},
		async put(key, value, options) {
			if (!key.startsWith(PREFIX)) return kv.put(key, value, options);
			await ask('/value', { key, expires: String(options.expiresAt) }, { method: 'PUT', body: new Uint8Array(value) });
		},
		async delete(key) {
			if (key.startsWith(PREFIX) && (await (await ask('/value', { key }, { method: 'DELETE' })).json()) === true) return;
			await kv.delete(key);
		},
		async list(prefix) {
			if (!prefix.startsWith(PREFIX)) return kv.list(prefix);
			const [kept, older]: [string[], string[]] = await Promise.all([ask('/list', { key: prefix }).then((response) => response.json() as Promise<string[]>), kv.list(prefix).catch(() => [])]);
			return [...new Set([...kept, ...older])];
		},
	};
}
