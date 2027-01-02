import { arrayOf, isInt, isNat, isRecord, isString } from '../core/check.ts';
import { parseLabels } from '../core/labels.ts';
import type { SecretRelays } from '../secret/host.ts';
import { createViewHandler, parseTheme, type ViewStorage } from '../view/handler.ts';
import { inboxStorage } from './inbox.ts';

export { SecretRelay } from '../secret/relay.ts';
export { ChoiceInbox } from './inbox.ts';

declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
	constructor(length: number);
}

type Kv = {
	getWithMetadata(key: string, type: 'stream'): Promise<{ value: ReadableStream<Uint8Array> | null; metadata: unknown }>;
	put(key: string, value: Uint8Array, options: { expiration: number; metadata?: { type: string; size: number } }): Promise<void>;
	delete(key: string): Promise<void>;
	list(options: { prefix: string; cursor?: string }): Promise<{ keys: { name: string }[]; list_complete: boolean; cursor?: string }>;
};

type Relays = { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };

export type Env = { VIEWS: Kv; SECRETS?: Relays; CHOICES?: Relays; BOT_ID: string; ALLOWED_USERS: string; UPLOAD_KEY: string; MEDIA_KEY: string; LABELS?: string; THEME?: string; PUBLIC_KEY?: string };

export function sliced(body: ReadableStream<Uint8Array>, start: number, end: number): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let offset = 0;
	return new ReadableStream({
		async pull(controller) {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return controller.close();
				const from = offset;
				offset += value.byteLength;
				if (offset <= start) continue;
				controller.enqueue(value.subarray(Math.max(0, start - from), Math.min(value.byteLength, end + 1 - from)));
				if (offset > end) {
					controller.close();
					await reader.cancel();
				}
				return;
			}
		},
		cancel: (reason) => reader.cancel(reason),
	});
}

const typeOf = (metadata: unknown) => (isRecord(metadata) && isString(metadata.type) ? { type: metadata.type } : {});

const kvStorage = (kv: Kv): ViewStorage => ({
	async get(key) {
		const { value, metadata } = await kv.getWithMetadata(key, 'stream');
		if (value === null) return undefined;
		return { value: new Uint8Array(await new Response(value).arrayBuffer()), ...typeOf(metadata) };
	},
	async open(key) {
		const { value, metadata } = await kv.getWithMetadata(key, 'stream');
		if (value === null) return undefined;
		return {
			...typeOf(metadata),
			...(isRecord(metadata) && isNat(metadata.size) ? { size: metadata.size } : {}),
			range: (start, end) => sliced(value, start, end).pipeThrough(new FixedLengthStream(end - start + 1)),
			cancel: () => value.cancel(),
		};
	},
	put: (key, value, { expiresAt, type }) =>
		kv.put(key, value, { expiration: Math.max(Math.ceil(expiresAt / 1000), Math.ceil(Date.now() / 1000) + 60), ...(type !== undefined ? { metadata: { type, size: value.byteLength } } : {}) }),
	delete: (key) => kv.delete(key),
	async list(prefix) {
		const names: string[] = [];
		let cursor: string | undefined;
		for (;;) {
			const page = await kv.list({ prefix, ...(cursor !== undefined ? { cursor } : {}) });
			names.push(...page.keys.map((key) => key.name));
			if (page.list_complete || page.cursor === undefined) return names;
			cursor = page.cursor;
		}
	},
});

const secretRelays =
	(relays: Relays): SecretRelays =>
	(id, request) =>
		relays.get(relays.idFromName(id)).fetch(request);

function variable<T>(env: Env, name: 'ALLOWED_USERS' | 'LABELS' | 'THEME', parse: (value: unknown) => T | undefined, fallback?: T): T | undefined {
	const text = env[name];
	if (!text) return fallback;
	const value = parse(JSON.parse(text));
	if (value === undefined) throw new TypeError(`${name} breaks its format`);
	return value;
}

function handlerOf(env: Env) {
	const theme = variable(env, 'THEME', parseTheme);
	const { CHOICES: choices } = env;
	const inbox = choices && ((request: Request) => choices.get(choices.idFromName('choices')).fetch(request));
	const kv = kvStorage(env.VIEWS);
	return createViewHandler({
		storage: inbox ? inboxStorage(kv, inbox) : kv,
		...(inbox ? { watchChoices: () => inbox(new Request('https://inbox/watch', { headers: { Upgrade: 'websocket' } })) } : {}),
		botId: env.BOT_ID,
		allowedUsers: variable(env, 'ALLOWED_USERS', (value) => (arrayOf(isInt)(value) ? value : undefined), []) ?? [],
		uploadKey: env.UPLOAD_KEY ?? '',
		mediaKey: env.MEDIA_KEY ?? '',
		labels: variable(env, 'LABELS', parseLabels, {}) ?? {},
		...(theme ? { theme } : {}),
		...(env.SECRETS ? { secretRelay: secretRelays(env.SECRETS) } : {}),
		...(env.PUBLIC_KEY ? { publicKey: env.PUBLIC_KEY } : {}),
	});
}

let built: { env: Env; handle: (request: Request) => Promise<Response> } | undefined;

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		try {
			if (built?.env !== env) built = { env, handle: handlerOf(env) };
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return new Response(`the view host is misconfigured: ${reason}`, {
				status: 500,
				headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' },
			});
		}
		return built.handle(request);
	},
};
