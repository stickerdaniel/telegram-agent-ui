import { isInt, isRecord, isString } from '../core/check.ts';
import { type Deferred, deferred } from './deferred.ts';
import { FORM_LIFE } from './form.ts';

export type RelayState = 'open' | 'received' | 'expired' | 'offline' | 'denied' | 'busy' | 'unknown' | 'failed' | 'large';
export type RelayAnswer = { state: RelayState } | { state: 'used'; at: number };

type Socket = { readyState: number; send(text: string): void; close(code: number, reason: string): void };
type ObjectState = {
	storage: { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void>; deleteAll(): Promise<void>; setAlarm(at: number): Promise<void> };
	blockConcurrencyWhile(run: () => Promise<void>): Promise<void>;
	acceptWebSocket(socket: Socket): void;
	getWebSockets(): Socket[];
	setWebSocketAutoResponse(pair: object): void;
};
declare const WebSocketPair: new () => { 0: Socket; 1: Socket };
declare const WebSocketRequestResponsePair: new (request: string, response: string) => object;

type Entry = { exp: number; digest: string; used?: { sid: string; at: number } };
type Flight = { sid: string; until: number; answered: Deferred<RelayAnswer> };

const CLOCK_SKEW = 60;
const ANSWER_WINDOW = 15_000;
const KEPT_AFTER = 3_600_000;
const OPEN = 1;

function fieldsOf(text: string): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(text);
		return isRecord(value) ? value : {};
	} catch {
		return {};
	}
}
const textIn = (fields: Record<string, unknown>, name: string) => (isString(fields[name]) ? fields[name] : '');

export class SecretRelay {
	readonly #state: ObjectState;
	#entry: Entry | undefined;
	#flight: Flight | undefined;

	constructor(state: ObjectState) {
		this.#state = state;
		state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
		void state.blockConcurrencyWhile(async () => {
			this.#entry = await state.storage.get<Entry>('entry');
		});
	}

	async fetch(request: Request): Promise<Response> {
		const { pathname } = new URL(request.url);
		if (pathname === '/hold') return this.#attach();
		const fields = fieldsOf(await request.text());
		const digest = textIn(fields, 'digest');
		if (pathname === '/open') return this.#register(fields.exp, digest);
		return Response.json(pathname === '/submit' ? await this.#submit(digest, textIn(fields, 'sid'), textIn(fields, 'sealed')) : this.#standing(digest));
	}

	async alarm(): Promise<void> {
		this.#entry = undefined;
		await this.#state.storage.deleteAll();
		for (const socket of this.#state.getWebSockets()) socket.close(1000, 'over');
	}

	webSocketMessage(socket: Socket, message: string | ArrayBuffer): Promise<void> {
		const fields = fieldsOf(String(message));
		return this.#answered(socket, fields.type, textIn(fields, 'sid'));
	}

	webSocketClose(socket: Socket): void {
		socket.close(1000, 'closed');
	}

	async #register(exp: unknown, digest: string): Promise<Response> {
		const now = Date.now() / 1000;
		const known = this.#entry;
		if (known) return Response.json({ open: known.exp === exp && known.digest === digest }, { status: known.exp === exp && known.digest === digest ? 200 : 409 });
		if (!isInt(exp) || exp <= now || exp > now + FORM_LIFE + CLOCK_SKEW) return Response.json({ open: false }, { status: 409 });
		this.#entry = { exp, digest };
		await this.#state.storage.put('entry', this.#entry);
		await this.#state.storage.setAlarm(exp * 1000 + KEPT_AFTER);
		return Response.json({ open: true });
	}

	#attach(): Response {
		if (!this.#entry) return Response.json({ open: false }, { status: 403 });
		const pair = new WebSocketPair();
		for (const old of this.#state.getWebSockets()) old.close(1000, 'replaced');
		this.#state.acceptWebSocket(pair[1]);
		const upgrade: ResponseInit & { webSocket: Socket } = { status: 101, webSocket: pair[0] };
		return new Response(null, upgrade);
	}

	#socket(): Socket | undefined {
		return this.#state.getWebSockets().find((socket) => socket.readyState === OPEN);
	}

	#standing(digest: string): RelayAnswer {
		const entry = this.#entry;
		if (!entry || entry.digest !== digest) return { state: 'denied' };
		if (entry.used) return { state: 'used', at: entry.used.at };
		if (Date.now() >= entry.exp * 1000) return { state: 'expired' };
		return { state: this.#socket() ? 'open' : 'offline' };
	}

	async #submit(digest: string, sid: string, sealed: string): Promise<RelayAnswer> {
		const standing = this.#standing(digest);
		if (standing.state === 'used' && this.#entry?.used?.sid === sid) return { state: 'received' };
		if (standing.state !== 'open') return standing;
		const now = Date.now();
		const current = this.#flight && this.#flight.until > now ? this.#flight : undefined;
		if (current && current.sid !== sid) return { state: 'busy' };
		const flight: Flight = { sid, until: now + ANSWER_WINDOW, answered: current?.answered ?? deferred() };
		this.#flight = flight;
		this.#socket()?.send(JSON.stringify({ type: 'submission', sid, sealed }));
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<RelayAnswer>((resolve) => {
			timer = setTimeout(() => resolve({ state: 'unknown' }), ANSWER_WINDOW);
		});
		const answer = await Promise.race([flight.answered.promise, late]);
		clearTimeout(timer);
		return answer;
	}

	async #answered(socket: Socket, type: unknown, sid: string): Promise<void> {
		if (!this.#entry || (type !== 'received' && type !== 'expired' && type !== 'failed')) return;
		if (type === 'received' && !this.#entry.used) {
			this.#entry = { ...this.#entry, used: { sid, at: Date.now() } };
			await this.#state.storage.put('entry', this.#entry);
		}
		const flight = this.#flight;
		if (flight && (flight.sid === sid || type === 'received')) {
			this.#flight = undefined;
			flight.answered.resolve(flight.sid === sid ? { state: type } : { state: 'used', at: this.#entry?.used?.at ?? Date.now() });
		}
		if (type === 'received') socket.send(JSON.stringify({ type: 'confirmed', sid }));
	}
}
