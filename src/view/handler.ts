import { askedOf } from '../core/asked.ts';
import { isInt, isRecord } from '../core/check.ts';
import { mergeLabels } from '../core/labels.ts';
import { CHOICE_ID } from '../core/shape.ts';
import type { ChoiceBinding, Labels, ShownPick, StoredChoice, User } from '../core/types.ts';
import { pageFiles } from '../secret/page.ts';
import { SECRET_FORMAT, type SecretRelays, secretHost } from '../secret/host.ts';
import { FRAME_PAGE, FRAME_POLICY } from './frame.ts';
import { offered, readCapped, sameSecret, upgraded } from './http.ts';
import { isPublicKey, verifyLaunchData } from './launch.ts';
import { MEDIA_URL_LIFE, MEDIA_WAIT, mediaPath, mediaSigned, PLACEHOLDER_SVG, parseRange } from './media.ts';
import { shellPage, shellPolicy, shellScriptHash } from './shell.ts';
import {
	bindingIssue,
	boundTabs,
	CHOICE_LIMITS,
	type ChoiceRecord,
	contextIssue,
	decode,
	encode,
	GENERATION,
	HOST_FORMATS,
	INDEX,
	isBinding,
	isChoiceComment,
	isMediaType,
	isPicks,
	isRef,
	isViewId,
	keys,
	optionTabs,
	parseChoiceKey,
	parseChoiceRecord,
	parseContext,
	parseManifest,
	parseUpload,
	parseViewRecord,
	sameTabs,
	sniff,
	tabLabels,
	VERSION,
	VIEW_LIMITS,
	type ViewRecord,
} from './stored.ts';
import { type CssVars, parseTheme, themeIssue } from './theme.ts';
import { WATCH_PATH, WATCH_PROTOCOL, watchTicket } from './watch.ts';

export { type LaunchVerdict, TELEGRAM_PUBLIC_KEY, verifyLaunchData } from './launch.ts';
export { SHELL_SCRIPT, shellScriptHash } from './shell.ts';
export { type CssVars, parseTheme, themeIssue } from './theme.ts';

export type StoredMedia = {
	type?: string;
	size?: number;
	range(start: number, end: number): ReadableStream<Uint8Array>;
	cancel(): Promise<void>;
};

export type ViewStorage = {
	get(key: string): Promise<{ value: Uint8Array; type?: string } | undefined>;
	open(key: string): Promise<StoredMedia | undefined>;
	put(key: string, value: Uint8Array, options: { expiresAt: number; type?: string }): Promise<void>;
	delete(key: string): Promise<void>;
	list(prefix: string): Promise<string[]>;
};

export type ViewHandlerConfig = {
	storage: ViewStorage;
	botId: string;
	allowedUsers: number[];
	uploadKey: string;
	mediaKey: string;
	labels?: Partial<Labels>;
	theme?: CssVars;
	publicKey?: string;
	secretRelay?: SecretRelays;
	watchChoices?: () => Promise<Response>;
};

type Status = 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 416 | 429 | 500;

const SECURITY = { 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' } as const;
const JSON_TYPE = 'application/json; charset=utf-8';

export const bytesMedia = (value: Uint8Array, type?: string): StoredMedia => ({
	...(type !== undefined ? { type } : {}),
	size: value.byteLength,
	range: (start, end) => new Blob([value.slice(start, end + 1)]).stream(),
	cancel: async () => {},
});

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': JSON_TYPE, 'Cache-Control': 'no-store' } });
const refuse = (status: Status, reason: string) => json({ error: reason }, status);
const bare = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

function secured(response: Response): Response {
	for (const [name, value] of Object.entries(SECURITY)) response.headers.set(name, value);
	return response;
}

function bounded<T>(promise: Promise<T>, ms: number, signal: AbortSignal): Promise<T | undefined> {
	if (ms <= 0 || signal.aborted) {
		promise.catch(() => undefined);
		return Promise.resolve(undefined);
	}
	return new Promise((resolve, reject) => {
		const end = (settle: () => void) => {
			clearTimeout(timer);
			signal.removeEventListener('abort', stop);
			settle();
		};
		const stop = () => end(() => resolve(undefined));
		const timer = setTimeout(stop, ms);
		signal.addEventListener('abort', stop, { once: true });
		promise.then(
			(value) => end(() => resolve(value)),
			(error: unknown) => end(() => reject(error)),
		);
	});
}

const picksFor = (viewer: User, picks: readonly ShownPick[]) => picks.flatMap(({ user, ...pick }) => (user === viewer.id ? [{ ...pick, own: true }] : pick.by === undefined ? [] : [pick]));

const UPLOAD_LIMIT = VIEW_LIMITS.valueBytes;
const CONTEXT_LIMIT = 256 * 1024;
const OPTION = /^(?:[0-9]|[1-7][0-9])$/;

function configIssue(config: ViewHandlerConfig): string | undefined {
	if (!/^\d{1,20}$/.test(config.botId)) return 'botId is the numeric id of the bot';
	if (config.allowedUsers.length === 0 || !config.allowedUsers.every(isInt)) return 'allowedUsers is a list of 1 or more Telegram user ids';
	if (config.uploadKey.length < 16 || config.mediaKey.length < 16) return 'uploadKey and mediaKey have 16 characters or more';
	if (config.publicKey !== undefined && !isPublicKey(config.publicKey)) return 'publicKey is 64 hex digits';
	if (config.theme !== undefined) return themeIssue(config.theme);
	return undefined;
}

export function createViewHandler(config: ViewHandlerConfig): (request: Request) => Promise<Response> {
	const issue = configIssue(config);
	if (issue !== undefined) throw new TypeError(`the view host cannot serve: ${issue}`);
	const { storage, botId, allowedUsers, uploadKey, mediaKey } = config;
	const labels = mergeLabels(config.labels);
	const theme = config.theme === undefined ? undefined : parseTheme(config.theme);
	const shell = shellPage({ labels, theme });
	const launch = { botId, allowedUsers: [...allowedUsers], ...(config.publicKey !== undefined ? { publicKey: config.publicKey } : {}) };

	const uploader = async (request: Request) => {
		const header = request.headers.get('Authorization') ?? '';
		return header.startsWith('Bearer ') && (await sameSecret(header.slice(7), uploadKey));
	};

	const secret =
		config.secretRelay &&
		secretHost({
			relay: config.secretRelay,
			files: pageFiles({ labels, theme }),
			uploader,
			launched: async (initData) => (await verifyLaunchData(initData, { ...launch, now: Date.now() })).ok,
		});
	const formats = secret ? [...HOST_FORMATS, SECRET_FORMAT] : HOST_FORMATS;

	async function viewOf(id: string): Promise<ViewRecord | undefined> {
		const stored = await storage.get(keys.view(id));
		const record = stored ? parseViewRecord(decode(stored.value)) : undefined;
		return record && record.expiresAt > Date.now() ? record : undefined;
	}

	async function committedMedia(id: string, generation: string, index: number, until: number, signal: AbortSignal) {
		for (;;) {
			if (signal.aborted || Date.now() >= until) return undefined;
			const opening = storage.open(keys.media(id, generation, index));
			const drop = () => void opening.then((late) => late?.cancel()).catch(() => undefined);
			const read = await bounded(Promise.all([storage.get(keys.manifest(id, generation)), opening]), until - Date.now(), signal).catch((error: unknown) => {
				drop();
				throw error;
			});
			if (!read) {
				drop();
				return undefined;
			}
			const [manifestValue, object] = read;
			const manifest = manifestValue ? parseManifest(decode(manifestValue.value)) : undefined;
			const entry = manifest?.media[index];
			if (entry && object && manifest && manifest.expiresAt > Date.now() && object.type === entry.type && (object.size === undefined || object.size === entry.size)) return { entry, object };
			await object?.cancel();
			if (manifest && (manifest.expiresAt <= Date.now() || !entry || object)) return undefined;
			const left = until - Date.now();
			const paused = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), Math.min(MEDIA_WAIT.pause, left)));
			if (!(await bounded(paused, left, signal))) return undefined;
		}
	}

	const htmlPage = (body: string, policy: string) =>
		new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy, 'Cache-Control': 'no-store' } });

	async function launchUser(request: Request): Promise<User | Response> {
		const header = request.headers.get('Authorization') ?? '';
		if (!header.startsWith('tma ')) return refuse(401, 'Authorization is tma <initData>');
		const verdict = await verifyLaunchData(header.slice(4), { ...launch, now: Date.now() });
		return verdict.ok ? verdict.user : refuse(401, verdict.reason);
	}

	async function contextOf(id: string, ref: string, now: number) {
		const stored = await storage.get(keys.context(id, ref));
		const found = stored ? parseContext(decode(stored.value)) : undefined;
		return found && found.expiresAt > now ? found : undefined;
	}

	async function getView(request: Request, url: URL): Promise<Response> {
		const user = await launchUser(request);
		if (user instanceof Response) return user;
		const id = url.searchParams.get('v') ?? '';
		const ref = url.searchParams.get('q');
		if (!isViewId(id)) return refuse(400, 'v is a view id of 22 base64url characters');
		if (ref !== null && !isRef(ref)) return refuse(400, 'q is a ref of 1 to 32 characters of [A-Za-z0-9_-]');
		const record = await viewOf(id);
		if (!record) return refuse(404, 'no such view');
		const now = Date.now();
		const context = ref !== null ? await contextOf(id, ref, now) : undefined;
		const expires = Math.min(now + MEDIA_URL_LIFE, record.expiresAt);
		const media = await Promise.all(record.media.map(async (_entry, index) => `${url.origin}${await mediaPath(mediaKey, { id, generation: record.generation, index, expires })}`));
		const picks = picksFor(user, context?.picks ?? []);
		const shown = context ? { context: context.body, asked: await askedOf(context.body, context.choice?.options), ...(context.choice ? { choice: context.choice } : {}), ...(picks.length > 0 ? { picks } : {}) } : {};
		return json({ view: record.view, ...shown, media, expiresAt: record.expiresAt, generation: record.generation });
	}

	async function getMedia(request: Request, url: URL, [id, generation, index]: string[]): Promise<Response> {
		const e = url.searchParams.get('e') ?? '';
		const s = url.searchParams.get('s') ?? '';
		if (id === undefined || generation === undefined || index === undefined || !isViewId(id) || !GENERATION.test(generation) || !INDEX.test(index) || !/^\d{1,15}$/.test(e)) {
			return refuse(403, 'the media URL is forged');
		}
		const expires = Number(e);
		const media = { id, generation, index: Number(index), expires };
		if (!(await mediaSigned(mediaKey, media, s))) return refuse(403, 'the media URL is forged');
		const started = Date.now();
		if (expires <= started) return refuse(403, 'the media URL expired');
		const found = await committedMedia(id, generation, media.index, Math.min(started + MEDIA_WAIT.window, expires), request.signal);
		const now = Date.now();
		if (expires <= now) {
			await found?.object.cancel();
			return refuse(403, 'the media URL expired');
		}
		if (!found) return new Response(PLACEHOLDER_SVG, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'" } });
		const { entry, object } = found;
		const { size } = entry;
		const headers: Record<string, string> = {
			'Content-Type': entry.type,
			'Accept-Ranges': 'bytes',
			'Cache-Control': `private, max-age=${Math.floor((expires - now) / 1000)}`,
		};
		const range = parseRange(request.headers.get('Range'), size);
		if (range.kind === 'unsatisfiable') {
			await object.cancel();
			return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
		}
		const { start, end } = range.kind === 'full' ? { start: 0, end: size - 1 } : range;
		const body = object.range(start, end);
		const length = String(end - start + 1);
		if (range.kind === 'full') return new Response(body, { headers: { ...headers, 'Content-Length': length } });
		return new Response(body, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': length } });
	}

	async function putView(request: Request, id: string): Promise<Response> {
		const body = await readCapped(request, UPLOAD_LIMIT);
		if (!body) return refuse(413, `a view upload has at most ${UPLOAD_LIMIT} bytes`);
		const parsed = parseUpload(decode(body), Date.now());
		if (!parsed.ok) return refuse(parsed.kind === 'format' ? 409 : 400, parsed.reason);
		const { generation, expiresAt, media, view } = parsed.upload;
		await storage.put(keys.manifest(id, generation), encode({ v: 1, expiresAt, media }), { expiresAt });
		await storage.put(keys.view(id), encode({ v: 1, generation, expiresAt, media, view }), { expiresAt });
		return json({ id, generation, expiresAt });
	}

	async function putMedia(request: Request, url: URL, [id, generation, index]: string[]): Promise<Response> {
		if (id === undefined || generation === undefined || index === undefined || !isViewId(id) || !GENERATION.test(generation) || !INDEX.test(index) || Number(index) >= VIEW_LIMITS.media) {
			return refuse(400, `the path is /api/media/<view id>/<generation>/<index below ${VIEW_LIMITS.media}>`);
		}
		const e = url.searchParams.get('e') ?? '';
		const expiresAt = Number(e);
		const now = Date.now();
		if (!/^\d{1,15}$/.test(e) || expiresAt <= now || expiresAt > now + VIEW_LIMITS.ahead) return refuse(400, `e is the expiry in ms, within the next ${VIEW_LIMITS.ahead / 86_400_000} days`);
		const declared = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
		if (!isMediaType(declared)) return refuse(415, 'Content-Type is image/png, image/jpeg, image/webp, image/gif or video/mp4');
		const bytes = await readCapped(request, VIEW_LIMITS.valueBytes);
		if (!bytes) return refuse(413, `a media file has at most ${VIEW_LIMITS.valueBytes} bytes`);
		if (bytes.byteLength === 0) return refuse(400, 'a media file has 1 byte or more');
		if (sniff(bytes) !== declared) return refuse(415, `the bytes are no ${declared}`);
		await storage.put(keys.media(id, generation, Number(index)), bytes, { expiresAt, type: declared });
		return json({ size: bytes.byteLength, type: declared });
	}

	async function putContext(request: Request, id: string, ref: string): Promise<Response> {
		if (!isRef(ref)) return refuse(400, 'a ref has 1 to 32 characters of [A-Za-z0-9_-]');
		const bytes = await readCapped(request, CONTEXT_LIMIT);
		if (!bytes) return refuse(413, `a context has at most ${CONTEXT_LIMIT} bytes`);
		const value = decode(bytes);
		const wrapped = isRecord(value) && 'body' in value;
		if (wrapped && Object.keys(value).some((key) => key !== 'body' && key !== 'choice' && key !== 'picks')) return refuse(400, 'a context is a body, or { body, choice?, picks? }');
		const body = wrapped ? value.body : value;
		const choice = wrapped ? value.choice : undefined;
		const picks = wrapped ? value.picks : undefined;
		if (picks !== undefined && !isPicks(picks)) return refuse(400, 'picks is a list of { by, user?, label, comment? }, or { user, label, comment? } for a pick that only its user sees');
		const problem = contextIssue(body);
		if (problem !== undefined) return refuse(400, problem);
		const record = await viewOf(id);
		if (!record) return refuse(404, 'no such view');
		const tabs = isRecord(choice) && choice.closed === true ? boundTabs(choice) : tabLabels(record.view);
		if (choice !== undefined && !isBinding(choice, tabs)) return refuse(400, bindingIssue(choice, tabs) ?? 'the binding breaks its type');
		const options = optionTabs(record.view.tabs);
		if (choice !== undefined && choice.closed !== true && options && !sameTabs(boundTabs(choice), options)) {
			return refuse(400, options.length === 0 ? 'every tab of the view is a comparison, so no question can be answered in it' : `a question answered in this view has its options in the order of the view: ${options.map((tab) => `"${tab}"`).join(', ')}`);
		}
		await storage.put(keys.context(id, ref), encode({ v: 1, expiresAt: record.expiresAt, body, ...(choice !== undefined ? { choice } : {}), ...(picks !== undefined ? { picks } : {}) }), { expiresAt: record.expiresAt });
		return json({ id, ref });
	}

	async function postAnswer(request: Request, url: URL): Promise<Response> {
		const user = await launchUser(request);
		if (user instanceof Response) return user;
		const query = (name: string) => url.searchParams.get(name) ?? '';
		const [id, ref, n, c] = [query('v'), query('q'), query('n'), query('c')] as const;
		if (!isViewId(id) || !isRef(ref) || !OPTION.test(n) || !CHOICE_ID.test(c)) {
			return refuse(400, 'the query is v=<view id>&q=<ref>&n=<option index 0 to 79>&c=<choice id of 22 base64url characters>&g=<generation of the opened view>&t=<asked of the opened view>');
		}
		const record = await viewOf(id);
		if (!record) return refuse(404, 'no such view');
		const now = Date.now();
		const context = await contextOf(id, ref, now);
		const binding: ChoiceBinding | undefined = context?.choice;
		if (!context || !binding) return refuse(404, `question ${ref} takes no answer in this view`);
		const index = Number(n);
		if (!binding.options.some((option) => option.index === index)) return refuse(400, `question ${ref} has no option ${index}`);
		if (binding.closed === true || (binding.expiresAt !== undefined && now >= binding.expiresAt)) return refuse(410, `question ${ref} is closed`);
		const bytes = await readCapped(request, CHOICE_LIMITS.comment * 4);
		if (!bytes) return refuse(413, 'the comment is too long');
		const comment = bytes.length ? new TextDecoder().decode(bytes).trim() : undefined;
		if (comment !== undefined && !isChoiceComment(comment)) return refuse(400, `the comment must have 1 to ${CHOICE_LIMITS.comment} characters`);
		const key = keys.choice(id, ref, c);
		const listed = await storage.list(keys.choices(id, ref));
		const stored = { view: id, ref, choice: c, stored: true };
		if (listed.includes(key)) return json(stored);
		const opened = url.searchParams.get('g');
		if (opened !== null && opened !== record.generation) return refuse(409, 'the view was replaced since it was opened');
		const asked = await askedOf(context.body, binding.options);
		const seen = url.searchParams.get('t');
		if (seen !== null && seen !== asked) return refuse(409, `question ${ref} was edited since the view was opened`);
		if (listed.length >= CHOICE_LIMITS.perRef) return refuse(429, `question ${ref} holds ${listed.length} choices that are not applied yet`);
		const expiresAt = Math.max(record.expiresAt, now + CHOICE_LIMITS.life);
		const choice: ChoiceRecord = { v: 1, expiresAt, index, user, at: now, asked, ...(binding.desk ? { desk: true } : {}), ...(comment !== undefined ? { comment } : {}) };
		await storage.put(key, encode(choice), { expiresAt });
		return json(stored);
	}

	async function getAnswers(): Promise<Response> {
		const now = Date.now();
		const choices: StoredChoice[] = [];
		for (const key of await storage.list(keys.choices())) {
			const named = parseChoiceKey(key);
			const stored = named ? await storage.get(key) : undefined;
			const record = stored ? parseChoiceRecord(decode(stored.value)) : undefined;
			if (named && record && record.expiresAt > now) {
				const { index, user, at, asked, desk, comment } = record;
				choices.push({ key, ...named, index, user, at, ...(asked !== undefined ? { asked } : {}), ...(desk ? { desk } : {}), ...(comment !== undefined ? { comment } : {}) });
			}
		}
		return json({ choices });
	}

	async function watchAnswers(request: Request): Promise<Response> {
		if (!config.watchChoices) return refuse(404, 'this host announces no choices');
		const ticket = offered(request, WATCH_PROTOCOL);
		if (ticket === undefined || !(await sameSecret(ticket, await watchTicket(uploadKey)))) return refuse(401, `a listener offers the protocols ${WATCH_PROTOCOL} and its ticket`);
		const response = await config.watchChoices();
		return response.status === 101 ? upgraded(response, WATCH_PROTOCOL) : refuse(500, 'the choices cannot be watched');
	}

	async function deleteAnswer(encoded: string): Promise<Response> {
		let key: string;
		try {
			key = decodeURIComponent(encoded);
		} catch {
			key = '';
		}
		if (!parseChoiceKey(key)) return refuse(400, 'the key is a:<view id>:<ref>:<choice id>');
		await storage.delete(key);
		return json({ key, deleted: true });
	}

	async function headView(id: string): Promise<Response> {
		const record = await viewOf(id);
		if (!record) return bare(404);
		const options = optionTabs(record.view.tabs);
		const recommended = record.view.tabs.find((tab) => tab.recommended)?.label;
		const header = (value: unknown) => encodeURIComponent(JSON.stringify(value));
		return bare(200, {
			'View-Tabs': header(tabLabels(record.view)),
			'View-Expires-At': String(record.expiresAt),
			...(options ? { 'View-Options': header({ options, recommended }) } : {}),
		});
	}

	async function deleteView(id: string): Promise<Response> {
		const record = await viewOf(id);
		if (!record) return refuse(404, 'no such view');
		await Promise.all(record.media.map((_entry, index) => storage.delete(keys.media(id, record.generation, index))));
		await storage.delete(keys.manifest(id, record.generation));
		await storage.delete(keys.view(id));
		return json({ id, deleted: true });
	}

	async function route(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const { method } = request;
		const parts = url.pathname.split('/').slice(1);
		const [first, second, third, fourth, fifth] = parts;
		if (secret && first === 'secret') return secret(request, url);
		if (method === 'GET' && url.pathname === '/') return htmlPage(shell, shellPolicy(url.origin, await shellScriptHash()));
		if (method === 'GET' && url.pathname === '/frame') return htmlPage(FRAME_PAGE, FRAME_POLICY);
		if (method === 'GET' && url.pathname === '/api/version') return json({ version: VERSION, formats });
		if (method === 'GET' && url.pathname === '/api/view') return getView(request, url);
		if (method === 'GET' && first === 'm' && parts.length === 4) return getMedia(request, url, parts.slice(1));
		if (method === 'POST' && url.pathname === '/api/answer') return postAnswer(request, url);
		if (method === 'GET' && url.pathname === WATCH_PATH) return watchAnswers(request);
		const answers = method === 'GET' && url.pathname === '/api/answers';
		const answer = method === 'DELETE' && first === 'api' && second === 'answer' && parts.length === 3 && third !== undefined;
		if (answers || answer) {
			if (!(await uploader(request))) return refuse(401, 'Authorization is Bearer <upload key>');
			return answers ? getAnswers() : deleteAnswer(third ?? '');
		}

		const viewPath = first === 'api' && second === 'view' && third !== undefined;
		const mediaPathed = first === 'api' && second === 'media' && parts.length === 5;
		if (!viewPath && !mediaPathed) return refuse(404, 'no such route');
		if (!(method === 'PUT' || method === 'HEAD' || method === 'DELETE')) return refuse(404, 'no such route');
		if (!(await uploader(request))) return method === 'HEAD' ? bare(401) : refuse(401, 'Authorization is Bearer <upload key>');
		if (mediaPathed) return method === 'PUT' ? putMedia(request, url, parts.slice(2)) : refuse(404, 'no such route');
		if (!isViewId(third ?? '')) return method === 'HEAD' ? bare(400) : refuse(400, 'a view id has 22 base64url characters');
		const id = third ?? '';
		if (parts.length === 3) {
			if (method === 'PUT') return putView(request, id);
			if (method === 'HEAD') return headView(id);
			return deleteView(id);
		}
		if (parts.length === 5 && fourth === 'context' && fifth !== undefined && method === 'PUT') return putContext(request, id, fifth);
		return refuse(404, 'no such route');
	}

	return async (request) => {
		try {
			return secured(await route(request));
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return secured(refuse(500, `the view host failed: ${reason}`));
		}
	};
}
