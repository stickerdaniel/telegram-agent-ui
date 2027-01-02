import { isRecord } from '../core/check.ts';
import { NOT_MODIFIED } from '../core/classify.ts';

export const TOKEN = '222:fake-token';
const BOT = { id: 222, is_bot: true, first_name: 'Probe', username: 'probe_bot' };
const PERSON = { id: 111, is_bot: false, first_name: 'Dana' };
export const GROUP = -1001234567890;
export const CHANNEL = -1009876543210;
const DATE = 1794908513;
const CONFLICT = 'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running';
const WEBHOOK_CONFLICT = "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first";
const FILE_SENDS: Record<string, 'photo' | 'video' | 'document'> = { sendPhoto: 'photo', sendVideo: 'video', sendDocument: 'document' };
const CAPTION_LIMIT = 1_024;

export type Received = { method: string; payload: Record<string, unknown>; files: { field: string; name: string; type: string; bytes: Uint8Array }[]; at: number };
export type Scripted = { status: number; description?: string; retryAfter?: number; migrateTo?: number };
type Message = Record<string, unknown> & { message_id: number; chat: { id: number; type: string } };
class Messages {
	readonly #held = new Map<string, Message>();
	get size() {
		return this.#held.size;
	}
	get(id: number, chat?: number): Message | undefined {
		if (chat !== undefined) return this.#held.get(`${chat}:${id}`);
		const [found, ...others] = this.values().filter((message) => message.message_id === id);
		if (others.length > 0) throw new Error(`message ${id} exists in several chats: name the chat`);
		return found;
	}
	set(message: Message): void {
		this.#held.set(`${message.chat.id}:${message.message_id}`, message);
	}
	delete({ chat, message_id: id }: Message): void {
		this.#held.delete(`${chat.id}:${id}`);
	}
	values(): Message[] {
		return [...this.#held.values()];
	}
	keys(): number[] {
		return this.values().map((message) => message.message_id);
	}
}

export type FakeUpdate = Record<string, unknown> & { update_id: number };

declare const Bun: { serve(options: { port: number; hostname: string; idleTimeout: number; fetch(request: Request): Response | Promise<Response> }): { port: number; stop(force: boolean): Promise<void> } };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (status: number, body: unknown) => Response.json(body, { status });
const ok = (result: unknown) => json(200, { ok: true, result });
const refusal = (status: number, description: string, parameters?: Record<string, number>) => json(status, { ok: false, error_code: status, description, ...(parameters ? { parameters } : {}) });
const parsed = (value: string): unknown => {
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
};

type Upload = Received['files'][number];
type Item = { kind: string; caption: unknown; file: Upload | undefined };

function itemsOf(method: string, payload: Record<string, unknown>, files: Upload[]): Item[] {
	const single = FILE_SENDS[method];
	if (single) return [{ kind: single, caption: payload.caption, file: files.find((file) => file.field === single) }];
	const media = Array.isArray(payload.media) ? payload.media : [];
	return media.map((entry: unknown) => {
		const item = isRecord(entry) ? entry : {};
		const field = typeof item.media === 'string' ? item.media.replace(/^attach:\/\//, '') : '';
		return { kind: String(item.type), caption: item.caption, file: files.find((file) => file.field === field) };
	});
}

function contentOf(item: Item, id: string): Record<string, unknown> {
	const size = item.file?.bytes.length ?? 0;
	const named = { file_id: id, file_unique_id: id, file_name: item.file?.name ?? '', mime_type: item.file?.type ?? '', file_size: size };
	if (item.kind === 'photo') return { photo: [{ file_id: id, file_unique_id: id, file_size: size, width: 64, height: 64 }] };
	if (item.kind === 'video') return { video: { ...named, width: 64, height: 64, duration: 1 } };
	return { document: named };
}

async function read(request: Request): Promise<Pick<Received, 'payload' | 'files'>> {
	const type = request.headers.get('content-type') ?? '';
	if (type.startsWith('multipart/form-data')) {
		const payload: Record<string, unknown> = {};
		const files: Received['files'] = [];
		for (const [field, value] of await request.formData()) {
			if (typeof value === 'string') payload[field] = parsed(value);
			else files.push({ field, name: value.name, type: value.type, bytes: new Uint8Array(await value.arrayBuffer()) });
		}
		return { payload, files };
	}
	const text = await request.text();
	const body = text === '' ? {} : parsed(text);
	return { payload: isRecord(body) ? body : {}, files: [] };
}

export function fakeBotApi() {
	const messages = new Messages();
	const others = new Messages();
	const old = new Set<Message>();
	const queue: FakeUpdate[] = [];
	const received: Received[] = [];
	const scripts = new Map<string, Scripted[]>();
	const stalls = new Map<string, Promise<void>>();
	let nextUpdate = 125546275;
	let batching = false;
	const lastIds = new Map<number, number>();
	let nextTopic = 40;
	let nextGroup = 14359268162828234;
	let webhook = '';
	let revoked = false;
	let topics = false;
	let miniApp = false;
	const members = new Map<number, { first_name: string; username?: string }>();
	const adminIn = new Set<number>();
	const served = new Map<string, { unique: string; path: string; bytes: Uint8Array<ArrayBuffer>; size?: number; end?: 'redirect' | 'cut' | 'unsized' }>();
	const ICONS = [
		{ custom_emoji_id: '5312536423851630001', emoji: '💡' },
		{ custom_emoji_id: '5312241539987020022', emoji: '✅' },
	];
	let poll: { respond: (response: Response) => void; timer: ReturnType<typeof setTimeout> } | undefined;

	const chatOf = (id: unknown) => (typeof id === 'number' && id < 0 ? { id, title: 'Crew', type: id === CHANNEL ? 'channel' : 'supergroup' } : { id: typeof id === 'number' ? id : 111, first_name: PERSON.first_name, type: 'private' });
	const opensNowhere = (payload: Record<string, unknown>) => chatOf(payload.chat_id).type !== 'private' && isRecord(payload.reply_markup) && JSON.stringify(payload.reply_markup).includes('"web_app"');

	const lastId = (chat: number) => lastIds.get(chat) ?? 1000;
	function nextId(chat: number): number {
		const id = lastId(chat) + 1;
		lastIds.set(chat, id);
		return id;
	}

	function newMessage(payload: Record<string, unknown>, content: Record<string, unknown>): Message {
		const chat = chatOf(payload.chat_id);
		const stored: Message = { message_id: nextId(chat.id), from: BOT, chat, date: DATE, ...content };
		messages.set(stored);
		return stored;
	}

	const isMessage = (value: unknown): value is Message => isRecord(value) && typeof value.message_id === 'number' && isRecord(value.chat);

	function named(payload: Record<string, unknown>): Message | undefined {
		const at = [Number(payload.message_id), Number(payload.chat_id)] as const;
		return messages.get(...at) ?? others.get(...at);
	}

	function editable(payload: Record<string, unknown>): Message | Response {
		const message = named(payload);
		if (!message) return refusal(400, 'Bad Request: message to edit not found');
		return messages.get(message.message_id, message.chat.id) || message.chat.type === 'channel' ? message : refusal(400, "Bad Request: message can't be edited");
	}

	function edited(message: Message, change: Record<string, unknown>, markup: unknown): Response {
		const before = JSON.stringify([message.rich_message, message.reply_markup]);
		Object.assign(message, change);
		if (markup === undefined) delete message.reply_markup;
		else message.reply_markup = markup;
		if (before === JSON.stringify([message.rich_message, message.reply_markup])) return refusal(400, `Bad Request: ${NOT_MODIFIED}: specified new message content and reply markup are exactly the same`);
		return ok({ ...message, edit_date: DATE + 1 });
	}

	function replied(payload: Record<string, unknown>): Record<string, unknown> {
		const message = isRecord(payload.reply_parameters) ? messages.get(Number(payload.reply_parameters.message_id), chatOf(payload.chat_id).id) : undefined;
		return message ? { reply_to_message: structuredClone(message) } : {};
	}

	function sendFiles(method: string, payload: Record<string, unknown>, files: Upload[]): Response {
		const items = itemsOf(method, payload, files);
		if (items.some((item) => typeof item.caption === 'string' && item.caption.length > CAPTION_LIMIT)) return refusal(400, 'Bad Request: message caption is too long');
		const group = method === 'sendMediaGroup' ? { media_group_id: String(++nextGroup) } : {};
		const sent = items.map((item) =>
			newMessage(payload, {
				...replied(payload),
				...group,
				...contentOf(item, `${item.kind}-${lastId(chatOf(payload.chat_id).id) + 1}`),
				...(typeof item.caption === 'string' ? { caption: item.caption } : {}),
			}),
		);
		return ok(method === 'sendMediaGroup' ? sent : sent[0]);
	}

	function deliver(): void {
		if (batching || !poll || queue.length === 0) return;
		const open = poll;
		poll = undefined;
		clearTimeout(open.timer);
		open.respond(ok([...queue]));
	}

	function getUpdates(payload: Record<string, unknown>): Response | Promise<Response> {
		if (webhook !== '') return refusal(409, WEBHOOK_CONFLICT);
		if (poll) {
			clearTimeout(poll.timer);
			poll.respond(refusal(409, CONFLICT));
			poll = undefined;
		}
		const offset = typeof payload.offset === 'number' ? payload.offset : undefined;
		if (offset !== undefined) queue.splice(0, queue.length, ...queue.filter((update) => update.update_id >= offset));
		if (queue.length > 0) return ok([...queue]);
		const timeout = typeof payload.timeout === 'number' ? payload.timeout : 0;
		return new Promise<Response>((respond) => {
			const timer = setTimeout(() => {
				if (poll?.timer === timer) poll = undefined;
				respond(ok([]));
			}, timeout * 1000);
			poll = { respond, timer };
		});
	}

	function answer(method: string, payload: Record<string, unknown>, files: Received['files']): Response | Promise<Response> {
		if (opensNowhere(payload)) return refusal(400, 'Bad Request: BUTTON_TYPE_INVALID');
		switch (method) {
			case 'getMe':
				return ok({ ...BOT, has_main_web_app: miniApp, ...(topics ? { has_topics_enabled: true } : {}) });
			case 'getChatMember': {
				if (payload.user_id === BOT.id) return ok({ status: adminIn.has(Number(payload.chat_id)) ? 'administrator' : 'member', user: BOT });
				const member = members.get(Number(payload.user_id));
				return member === undefined ? refusal(400, 'Bad Request: user not found') : ok({ status: 'member', user: { id: payload.user_id, is_bot: false, ...member } });
			}
			case 'getChat':
				return ok(chatOf(payload.chat_id));
			case 'getFile': {
				const file = served.get(String(payload.file_id));
				if (!file) return refusal(400, 'Bad Request: invalid file_id');
				return ok({ file_id: payload.file_id, file_unique_id: file.unique, file_size: file.size ?? file.bytes.length, file_path: file.path });
			}
			case 'setChatPhoto':
				return adminIn.has(Number(payload.chat_id)) && files.some((file) => file.field === 'photo') ? ok(true) : refusal(400, 'Bad Request: not enough rights to change chat photo');
			case 'setChatDescription':
				return adminIn.has(Number(payload.chat_id)) ? ok(true) : refusal(400, 'Bad Request: not enough rights to set chat description');
			case 'createForumTopic':
				return ok({ message_thread_id: ++nextTopic, name: payload.name, icon_color: 7322096 });
			case 'getForumTopicIconStickers':
				return ok(ICONS.map((icon) => ({ ...icon, file_id: `icon-${icon.custom_emoji_id}`, file_unique_id: `u-${icon.custom_emoji_id}`, type: 'custom_emoji', width: 512, height: 512, is_animated: false, is_video: false })));
			case 'getWebhookInfo':
				return ok({ url: webhook, has_custom_certificate: false, pending_update_count: queue.length });
			case 'getUpdates':
				return getUpdates(payload);
			case 'editMessageText': {
				const message = editable(payload);
				return message instanceof Response ? message : edited(message, { rich_message: payload.rich_message }, payload.reply_markup);
			}
			case 'editMessageReplyMarkup': {
				const message = editable(payload);
				if (message instanceof Response) return message;
				if (isRecord(payload.reply_markup) && !Array.isArray(payload.reply_markup.inline_keyboard)) return refusal(400, 'Bad Request: inline keyboard expected');
				return edited(message, {}, payload.reply_markup);
			}
			case 'pinChatMessage':
			case 'unpinChatMessage':
				return named(payload) ? ok(true) : refusal(400, `Bad Request: message to ${method === 'pinChatMessage' ? 'pin' : 'unpin'} not found`);
			case 'deleteMessage': {
				const message = named(payload);
				if (!message) return refusal(400, 'Bad Request: message to delete not found');
				if (old.has(message)) return refusal(400, `Bad Request: message can't be deleted${message.chat.type === 'private' ? ' for everyone' : ''}`);
				messages.delete(message);
				others.delete(message);
				return ok(true);
			}
			case 'sendRichMessage':
				return ok(newMessage(payload, { ...replied(payload), rich_message: payload.rich_message, ...(payload.reply_markup !== undefined ? { reply_markup: payload.reply_markup } : {}) }));
			default:
				if (method === 'sendMediaGroup' || method in FILE_SENDS) return sendFiles(method, payload, files);
				return ok(true);
		}
	}

	async function serveFile(token: string, path: string): Promise<Response> {
		received.push({ method: 'download', payload: { path }, files: [], at: Date.now() });
		await stalls.get('download');
		if (revoked || token !== TOKEN) return json(401, { ok: false, error_code: 401, description: 'Unauthorized' });
		const file = [...served.values()].find((candidate) => candidate.path === path);
		if (!file) return json(404, { ok: false, error_code: 404, description: 'Not Found' });
		if (file.end === 'redirect') return new Response(null, { status: 302, headers: { location: `${url}/file/bot${TOKEN}/elsewhere` } });
		if (file.end === 'unsized') {
			const parts = [file.bytes.slice(0, 8), file.bytes.slice(8)];
			const body = new ReadableStream<Uint8Array>({
				async pull(controller) {
					const part = parts.shift();
					if (!part) return controller.close();
					controller.enqueue(part);
					await sleep(20);
				},
			});
			return new Response(body, { headers: { 'content-type': 'application/octet-stream' } });
		}
		if (file.end !== 'cut') return new Response(file.bytes, { headers: { 'content-type': 'application/octet-stream' } });
		const half = file.bytes.slice(0, Math.floor(file.bytes.length / 2));
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(half);
				setTimeout(() => controller.error(new Error('the connection was cut')), 50);
			},
		});
		return new Response(body, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(file.bytes.length) } });
	}

	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		idleTimeout: 0,
		async fetch(request) {
			const download = /^\/file\/bot([^/]+)\/(.+)$/.exec(new URL(request.url).pathname);
			if (download?.[1] && download[2]) return serveFile(download[1], decodeURIComponent(download[2]));
			const match = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(request.url).pathname);
			if (!match?.[1] || !match[2]) return json(404, { ok: false, error_code: 404, description: 'Not Found' });
			const [, token, method] = match;
			const { payload, files } = await read(request);
			received.push({ method, payload, files, at: Date.now() });
			await stalls.get(method);
			if (revoked || token !== TOKEN) return refusal(401, 'Unauthorized');
			const scripted = scripts.get(method)?.shift();
			if (scripted) return refusal(scripted.status, scripted.description ?? (scripted.status === 429 ? `Too Many Requests: retry after ${scripted.retryAfter ?? 1}` : 'Bad Request'), { ...(scripted.retryAfter !== undefined ? { retry_after: scripted.retryAfter } : {}), ...(scripted.migrateTo !== undefined ? { migrate_to_chat_id: scripted.migrateTo } : {}) });
			return answer(method, payload, files);
		},
	});

	function push(update: Record<string, unknown>, id?: number): FakeUpdate {
		const full: FakeUpdate = { ...update, update_id: id ?? nextUpdate++ };
		if (isMessage(update.message)) others.set(update.message);
		queue.push(full);
		deliver();
		return full;
	}

	const url = `http://127.0.0.1:${server.port}`;
	return {
		url,
		token: TOKEN,
		file(id: string, options: { unique: string; path: string; bytes: Uint8Array<ArrayBuffer>; size?: number; end?: 'redirect' | 'cut' | 'unsized' }) {
			served.set(id, options);
		},
		setTopics(on: boolean) {
			topics = on;
		},
		setMember(id: number, name: string, username?: string) {
			members.set(id, { first_name: name, ...(username !== undefined ? { username } : {}) });
		},
		setAdmin(chat: number) {
			adminIn.add(chat);
		},
		setMiniApp(on: boolean) {
			miniApp = on;
		},
		received,
		messages,
		others,
		age(id: number, chat?: number) {
			const message = messages.get(id, chat);
			if (message) old.add(message);
		},
		calls: (method: string) => received.filter((call) => call.method === method),
		push,
		batch(pushes: () => void): void {
			batching = true;
			try {
				pushes();
			} finally {
				batching = false;
				deliver();
			}
		},
		tap(id: number, button: number, options: { user?: number; name?: string; callback?: string; chat?: number } = {}): FakeUpdate {
			const shown = messages.get(id, options.chat);
			if (!shown) throw new Error(`message ${id} does not exist`);
			const markup = shown.reply_markup;
			const rows = isRecord(markup) && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard.flat() : [];
			const pressed: unknown = rows[button];
			const data = isRecord(pressed) && typeof pressed.callback_data === 'string' ? pressed.callback_data : undefined;
			if (data === undefined) throw new Error(`message ${id} has no button ${button}`);
			const from = { ...PERSON, id: options.user ?? PERSON.id, first_name: options.name ?? PERSON.first_name };
			return push({ callback_query: { id: options.callback ?? String(nextUpdate), from, message: structuredClone(shown), chat_instance: '-3510754414410900789', data } });
		},
		reply(id: number, text: string, options: { user?: number; name?: string; chat?: number } = {}): FakeUpdate {
			const shown = messages.get(id, options.chat);
			if (!shown) throw new Error(`message ${id} does not exist`);
			const from = { ...PERSON, id: options.user ?? PERSON.id, first_name: options.name ?? PERSON.first_name };
			const message = { message_id: nextId(shown.chat.id), from, chat: shown.chat, date: DATE + 2, reply_to_message: structuredClone(shown), text };
			return push({ message });
		},
		say(text: string, options: { user?: number; chat?: { id: number; type: string }; update?: number } = {}): FakeUpdate {
			const from = { ...PERSON, id: options.user ?? PERSON.id };
			const chat = options.chat ? { ...options.chat, first_name: PERSON.first_name } : chatOf(from.id);
			return push({ message: { message_id: nextId(chat.id), from, chat, date: DATE + 2, text } }, options.update);
		},
		fail(method: string, ...answers: Scripted[]) {
			scripts.set(method, [...(scripts.get(method) ?? []), ...answers]);
		},
		stall(method: string): () => void {
			let release = () => {};
			stalls.set(
				method,
				new Promise<void>((resolve) => {
					release = () => {
						stalls.delete(method);
						resolve();
					};
				}),
			);
			return release;
		},
		setWebhook(url: string) {
			webhook = url;
			if (poll) {
				clearTimeout(poll.timer);
				poll.respond(refusal(409, 'Conflict: terminated by setWebhook request'));
				poll = undefined;
			}
		},
		revoke() {
			revoked = true;
		},
		async waitFor(method: string, match: (call: Received) => boolean = () => true, ms = 60_000): Promise<Received> {
			const deadline = Date.now() + ms;
			for (;;) {
				const found = received.find((call) => call.method === method && match(call));
				if (found) return found;
				if (Date.now() > deadline) throw new Error(`no ${method} call arrived within ${ms} ms; calls: ${received.map((call) => call.method).join(', ')}`);
				await sleep(20);
			}
		},
		stop() {
			if (poll) clearTimeout(poll.timer);
			stalls.clear();
			void server.stop(true);
		},
	};
}
export type FakeBotApi = ReturnType<typeof fakeBotApi>;
