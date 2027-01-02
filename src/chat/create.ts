import { askedOf } from '../core/asked.ts';
import { arrayOf, isInt, isRecord, isString, optional, sameJson } from '../core/check.ts';
import { classify } from '../core/classify.ts';
import { isBody, isSent } from '../core/guards.ts';
import { mergeLabels } from '../core/labels.ts';
import { mentionIssue, mentionsIn, namesIn } from '../core/mentions.ts';
import { parseQuestion } from '../core/parse.ts';
import { choicesOf, identity, isGroup, isNamed, isShared, picksOf, votesOf } from '../core/people.ts';
import { isFrom, locate, RECHECK_DELAY, reduce, userOf } from '../core/reduce.ts';
import { type AppButton, bindingOf, callbackData, inView, kindOf, questionBody, recommendedIn, render, renderEdit, withAppButton, withShapes } from '../core/render.ts';
import { groupPlace, replacement, replacementBody } from '../core/replace.ts';
import { isHookRef, isOrigin, LIMITS as SHAPE, REF, VIEW_ID } from '../core/shape.ts';
import {
	type Answer,
	type Attachment,
	type Body,
	type Call,
	type CallClass,
	type CallResponse,
	type Deletion,
	type Handled,
	type Json,
	type Labels,
	type Outcome,
	type Publishable,
	type Question,
	type QuestionEvent,
	type Readable,
	type Sent,
	ShapeError,
	type Spec,
	type Step,
	type Store,
	type StoredChoice,
	TokenRefused,
	type UndeletedMessage,
	type Update,
	type User,
	type ViewClient,
	type Vote,
	type Warning,
} from '../core/types.ts';
import { type VideoShape, videoShape } from '../core/video.ts';
import { DEADLINES, dateOf, deadlineOf, messageIds, NAME_WAIT, NO_ANSWER, paced, RETRY_WINDOW, replyingTo, START_WINDOW, sleep, within } from './calls.ts';
import { parseListener, DELIVERY_ATTEMPTS, LISTENER_KEY, listenerStatus, pushes, readRenewed, renew, spent } from './listener.ts';
import { deleteCall, isGone, ownershipOf, probeCall } from './ownership.ts';

export type Delivered = Extract<Handled, { kind: 'answered' }> & { delivery: string };

export type ChatIO = {
	call: (call: Call, files?: Record<string, Publishable>) => Promise<CallResponse>;
	store: Store;
	chat: number;
	allow?: number[];
	labels?: Partial<Labels>;
	now?: () => number;
	viewOrigin?: string;
	botUsername?: string;
	views?: ViewClient;
	files?: (paths: string[]) => Promise<Readable>;
	fileLimit?: number;
	guards?: ((spec: Spec) => string | undefined)[];
	onAnswer?: (answer: Delivered) => Promise<void>;
	replies?: boolean;
};

export type SendOptions = { ref?: string; topic?: number; replyTo?: number; meta?: Json; expiresAt?: number; strict?: boolean; dryRun?: boolean; needsListener?: boolean; versionOf?: string };
export type PickOptions = { label: string; user?: number; comment?: string };
export type Waited = { status: 'pending' | 'answered' | 'closed'; answer?: Answer; by?: User; votes?: Vote[]; listener: { alive: boolean; stopped?: string } };

export type Chat = {
	send(spec: Spec, options?: SendOptions): Promise<Outcome>;
	edit(sent: Sent, body: Body): Promise<Outcome>;
	close(ref: string, body?: Body, options?: { answer?: string }): Promise<Outcome>;
	delete(messages: number[], options?: { dryRun?: boolean }): Promise<Deletion>;
	handle(update: Update): Promise<Handled>;
	choose(choice: StoredChoice): Promise<Handled>;
	pick(ref: string, options: PickOptions): Promise<Outcome>;
	unpick(ref: string, options?: { user?: number }): Promise<Outcome>;
	wait(ref: string, options?: { seconds?: number }): Promise<Waited>;
	flush(options?: { restart?: boolean }): Promise<void>;
	get(ref: string): Promise<Question | undefined>;
	updates: readonly ['message', 'callback_query'];
};

type Refused = Extract<Outcome, { kind: 'refused' }>;

export { DELIVERY_ATTEMPTS };
export const deliveryKey = (question: Pick<Question, 'ref' | 'seq'>) => `${question.ref}:${question.seq}`;
export const WAIT_SECONDS = { default: 10, most: 50 } as const;
const WAIT_POLL = 200;
const LIMITS = { photo: 10_000_000, file: 50_000_000 } as const;
const UPDATES = ['message', 'callback_query'] as const;
const OK: CallClass = { kind: 'ok', result: null };
const REF_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export const questionKey = (ref: string) => `q:${ref}`;
export const tombstoneKey = (ref: string) => `t:${ref}`;
export const indexKey = (at: { chat: number; message: number }) => `m:${at.chat}:${at.message}`;

const refused = (code: Refused['code'], reason: string): Refused => ({ kind: 'refused', code, reason });
const sentOf = (question: Question): Sent | undefined => ('sent' in question ? question.sent : undefined);
const statusOf = (question: Question) => (question.status === 'answered' || question.status === 'closed' ? question.status : 'pending');
const recommending = (step: Step, { ref, recommended }: Question): Step => {
	const { reply_markup: markup } = step.call.payload;
	if (recommended === undefined || !isRecord(markup) || !Array.isArray(markup.inline_keyboard)) return step;
	const mark = (button: unknown) => (isRecord(button) && button.callback_data === callbackData(ref, recommended) ? { style: 'primary', ...button } : button);
	return { ...step, call: { ...step.call, payload: { ...step.call.payload, reply_markup: { inline_keyboard: markup.inline_keyboard.map((row: unknown) => (Array.isArray(row) ? row.map(mark) : row)) } } } };
};
const showing = (step: Step, body: Body): Step => ({ ...step, call: { ...step.call, payload: { ...step.call.payload, rich_message: body } } });
const isMessageId = (value: unknown): value is number => isInt(value) && value > 0;
const isRefusal = (result: CallClass | undefined) => result?.kind === 'refused' && result.code === 'server';
const isQuestionSpec = (spec: Spec): spec is Question['spec'] => spec.answer !== undefined;
function sameRef(ref: string, value: unknown): Question | undefined {
	const question = parseQuestion(value);
	return question?.ref === ref ? question : undefined;
}
function withRecheck(question: Question, recheckAt: number | undefined): Question {
	const { recheckAt: _recheckAt, ...shown } = question.shown;
	return { ...question, shown: recheckAt === undefined ? shown : { ...shown, recheckAt } };
}
const answerText = (answer: Answer) => (answer.kind === 'text' ? answer.text : answer.label);
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500) || 'no reason given';

function shapeRefusal(error: unknown): Refused {
	if (error instanceof ShapeError) return refused('shape', error.message);
	throw error;
}

function randomId(length: number): string {
	return [...crypto.getRandomValues(new Uint8Array(length))].map((byte) => REF_ALPHABET.charAt(byte % 32)).join('');
}

async function closeAll(files: Publishable[]): Promise<void> {
	await Promise.allSettled([...new Set(files)].map((file) => file.close()));
}

function failure(result: CallClass): { class: 'refused' | 'uncertain'; reason: string } {
	if (result.kind === 'refused') return { class: 'refused', reason: result.reason };
	if (result.kind === 'retry') return { class: 'refused', reason: `the server asked to wait longer than ${RETRY_WINDOW / 1000} s` };
	if (result.kind === 'unchanged') return { class: 'refused', reason: 'the server answered as if to an edit' };
	return { class: 'uncertain', reason: 'the files step got no answer' };
}

type AppSender = (body: Body, button: AppButton, options: Pick<SendOptions, 'topic' | 'replyTo'>) => Promise<Outcome>;
const appSenders = new WeakMap<Chat, AppSender>();

export const sendForm = (chat: Chat, ...sent: Parameters<AppSender>): Promise<Outcome> => {
	const sender = appSenders.get(chat);
	if (!sender) throw new TypeError('the chat was not made by createChat');
	return sender(...sent);
};

export function createChat(io: ChatIO): Chat {
	const { store, chat } = io;
	if (!isInt(chat)) throw new ShapeError('chat is not an integer');
	const allow = io.allow ?? [chat];
	if (!arrayOf(isInt)(allow)) throw new ShapeError('allow is not a list of user ids');
	if (io.viewOrigin !== undefined && !isOrigin(io.viewOrigin)) throw new ShapeError(`the view origin "${io.viewOrigin}" is not an https origin`);
	const fileLimit = io.fileLimit ?? LIMITS.file;
	if (!isInt(fileLimit) || fileLimit < 1) throw new ShapeError('fileLimit is not a positive number of bytes');
	const labels = mergeLabels(io.labels);
	const now = io.now ?? Date.now;
	const origin = io.viewOrigin !== undefined ? { viewOrigin: io.viewOrigin } : {};
	const viewOf = (spec: Spec) => (spec.view !== undefined && io.viewOrigin !== undefined ? { view: { id: spec.view, origin: io.viewOrigin } } : {});

	const apply = (question: Question, event: QuestionEvent): Question => reduce(question, event, { now: now(), labels }).question ?? question;

	const expired = (question: Question) => question.expiresAt !== undefined && now() >= question.expiresAt;

	const questionOf = async (ref: string) => sameRef(ref, await store.get(questionKey(ref)));

	async function load(ref: string): Promise<{ question: Question | undefined; held: boolean }> {
		const value = await store.get(questionKey(ref));
		return { question: sameRef(ref, value), held: value !== undefined };
	}

	async function save(previous: Question | undefined, next: Question): Promise<Question> {
		if (previous && sameJson(previous, next)) return next;
		const read = parseQuestion(JSON.parse(JSON.stringify(next)));
		if (!read || !sameJson(read, next)) throw new Error(`question ${next.ref} would not read back from the store`);
		await store.set(questionKey(next.ref), next);
		return next;
	}

	async function bury(ref: string): Promise<void> {
		await store.set(tombstoneKey(ref), { v: 1, at: now() });
		await store.delete(questionKey(ref));
	}

	async function index(question: Question): Promise<void> {
		const sent = sentOf(question);
		if (sent && (await store.get(indexKey(sent))) !== question.ref) await store.set(indexKey(sent), question.ref);
	}

	async function rebuildIndex(): Promise<void> {
		for (const key of await store.list('q:')) {
			const question = parseQuestion(await store.get(key));
			if (question) await index(question);
		}
	}

	async function indexed(at: { chat: number; message: number }): Promise<string | undefined> {
		const entry = await store.get(indexKey(at));
		if (isString(entry)) return entry;
		await rebuildIndex();
		const rebuilt = await store.get(indexKey(at));
		return isString(rebuilt) ? rebuilt : undefined;
	}

	function invoke(call: Call, files?: Record<string, Publishable>): Promise<CallResponse> {
		try {
			return io.call(call, files).catch(() => NO_ANSWER);
		} catch {
			return Promise.resolve(NO_ANSWER);
		}
	}

	async function request(call: Call, files?: Record<string, Publishable>): Promise<CallClass> {
		const response = await paced(call, () => within(invoke(call, files), deadlineOf(call), NO_ANSWER));
		return classify(call.method, response);
	}

	async function requestMarked(call: Call, startBy: number): Promise<{ result: CallClass; start: number } | undefined> {
		let start = 0;
		const response = await paced(call, () => {
			start = now();
			return start > startBy ? Promise.resolve(undefined) : within(invoke(call), deadlineOf(call), NO_ANSWER);
		});
		return response && { result: classify(call.method, response), start };
	}

	function unlessToken(result: CallClass): CallClass {
		if (result.kind === 'refused' && result.code === 'token') throw new TokenRefused(`the server refused the bot token: ${result.reason}`);
		return result;
	}

	async function requestRetrying(call: Call, files?: Record<string, Publishable>): Promise<CallClass> {
		const first = await request(call, files);
		if (first.kind !== 'retry') return first;
		const wait = (first.at ?? now()) - now();
		if (wait > RETRY_WINDOW) return first;
		await sleep(Math.max(0, wait));
		return request(call, files);
	}

	async function told(call: Call): Promise<unknown> {
		const response = await within(invoke(call), NAME_WAIT, NO_ANSWER);
		return 'ok' in response && response.ok ? response.result : undefined;
	}

	async function memberOf(id: number) {
		const member = await told({ method: 'getChatMember', payload: { chat_id: chat, user_id: id } });
		return isRecord(member) && isFrom(member.user) && member.user.id === id ? member.user : undefined;
	}

	async function namedOf(id: number): Promise<User | undefined> {
		const member = await memberOf(id);
		const user = member && userOf(member);
		return user && isNamed(user) ? user : undefined;
	}

	async function withPeople(question: Question): Promise<Question> {
		if (!isShared(question) || question.spec.answer.type !== 'choice') return question;
		const people = (await Promise.all(question.allow.map(namedOf))).filter((user) => user !== undefined);
		return people.length === question.allow.length ? { ...question, people } : question;
	}

	async function mentionRefusal(body: Body, attach: Attachment[] = []): Promise<Refused | undefined> {
		if (!isGroup(chat)) return undefined;
		const inBody = mentionsIn(body);
		const inCaptions = attach.flatMap((file) => namesIn(file.caption ?? ''));
		const unknown = (names: string[], usernames: string[]) => names.filter((name) => !usernames.some((username) => username.toLowerCase() === name.toLowerCase()));
		const own = io.botUsername !== undefined ? [io.botUsername] : [];
		const names = unknown([...new Set([...inBody.names, ...inCaptions])], own);
		const ids = inBody.ids.filter((id) => !allow.some((user) => String(user) === id));
		if (names.length === 0 && ids.length === 0) return undefined;
		const asksBot = ids.length > 0 || own.length === 0;
		const [members, me] = await Promise.all([names.length > 0 ? Promise.all(allow.map(memberOf)) : [], asksBot ? told({ method: 'getMe', payload: {} }) : undefined]);
		const bot = isFrom(me) ? me : undefined;
		const usernames = [...members, ...(own.length === 0 ? [bot] : [])].flatMap((user) => (user && 'username' in user && isString(user.username) ? [user.username] : []));
		const strangers = { names: unknown(names, usernames), ids: ids.filter((id) => id !== String(bot?.id)) };
		if (strangers.names.length === 0 && strangers.ids.length === 0) return undefined;
		const inCaption = unknown(inCaptions, [...usernames, ...own]).length > 0;
		const silent = [...(strangers.names.length > 0 ? allow.filter((_, index) => members[index] === undefined).map((id) => `user ${id}`) : []), ...(asksBot && !bot ? ['the bot'] : [])];
		return refused(silent.length > 0 ? 'server' : 'shape', mentionIssue(strangers, { users: allow, usernames: [...usernames, ...own], silent }, inCaption));
	}

	function withRecommended(question: Question, tab: string | undefined): Question {
		const { answer } = question.spec;
		const recommended = tab !== undefined && answer.type === 'choice' && recommendedIn(answer) === undefined ? answer.options.findIndex((option) => option.tab === tab) : -1;
		return recommended < 0 ? question : { ...question, recommended };
	}

	async function bindTabs(asked: Question): Promise<Question | Refused> {
		const { views } = io;
		const { spec } = asked;
		const view = spec.view;
		const tabs = spec.answer.type === 'choice' ? spec.answer.options.flatMap((option) => (option.tab !== undefined ? [option.tab] : [])) : [];
		if (view === undefined || !views || tabs.length === 0) return asked;
		const found = await hosted(() => views.has(view));
		if (!found) return refused('server', `the view host gave no answer about the view ${view}`);
		if (found.kind === 'refused') return refused('server', `the view host refused to read the view ${view}: ${found.reason}`);
		if (found.kind === 'missing') return refused('shape', `the view ${view} is not on the view host`);
		const lacking = tabs.find((tab) => !found.tabs.includes(tab));
		return lacking === undefined ? withRecommended(asked, found.recommended) : refused('shape', `the view ${view} has no tab "${lacking}", its tabs are ${found.tabs.map((tab) => `"${tab}"`).join(', ')}`);
	}

	async function groupRefusal(spec: Spec): Promise<Refused | undefined> {
		const { views } = io;
		const stranger = await mentionRefusal(spec.body, spec.attach);
		if (stranger) return stranger;
		if (!isGroup(chat) || spec.view === undefined || !views) return undefined;
		const version = await hosted(() => views.version());
		if (!version) return refused('view-host', 'the view host gave no answer about its formats');
		if (version.kind === 'refused') return refused('view-host', `the view host refused to name its formats: ${version.reason}`);
		const needed = ['start', ...(spec.answer?.type === 'choice' && isShared({ chat, allow }) ? ['picks'] : [])];
		return needed.every((format) => version.formats.includes(format)) ? undefined : refused('view-host', 'the view host opens no view from a group: a person runs telegram-agent-ui view deploy');
	}

	function hosted<T>(request: () => Promise<T>): Promise<T | undefined> {
		return within(
			Promise.resolve()
				.then(request)
				.catch(() => undefined),
			DEADLINES.call,
			undefined,
		);
	}

	async function bindView(asked: Question): Promise<Question | Refused> {
		const { views } = io;
		const view = asked.spec.view;
		if (!views || view === undefined) return refused('view-host', 'a question answered in its view needs the client of a view host, and createChat was given none');
		const version = await hosted(() => views.version());
		if (!version) return refused('view-host', 'the view host gave no answer about its formats');
		if (version.kind === 'refused') return refused('view-host', `the view host refused to name its formats: ${version.reason}`);
		if (!version.formats.includes('answers')) return refused('view-host', 'the view host takes no answers in a view: a person runs telegram-agent-ui view deploy');
		const found = await hosted(() => views.has(view));
		if (!found) return refused('view-host', `the view host gave no answer about the view ${view}`);
		if (found.kind === 'refused') return refused('view-host', `the view host refused to read the view ${view}: ${found.reason}`);
		if (found.kind === 'missing') return refused('view-host', `the view ${view} is not on the view host`);
		const binding = bindingOf(asked);
		const lacking = binding?.options.find((option) => !found.tabs.includes(option.tab));
		if (lacking) return refused('view-host', `the view ${view} has no tab "${lacking.tab}", its tabs are ${found.tabs.map((tab) => `"${tab}"`).join(', ')}`);
		const expiresAt = Math.min(asked.expiresAt ?? found.expiresAt, found.expiresAt);
		const question = withRecommended({ ...asked, expiresAt }, found.recommended);
		const stored = await writeContext(question);
		if (stored.kind !== 'ok') return refused('view-host', `the view host did not store the question with its options${stored.kind === 'refused' ? `: ${stored.reason}` : ''}`);
		return question;
	}

	async function writeContext(question: Question): Promise<CallClass> {
		const { views } = io;
		const view = question.spec.view;
		if (view === undefined || !views) return OK;
		if (question.viewOrigin !== io.viewOrigin) {
			return { kind: 'refused', code: 'server', reason: `the view button opens ${question.viewOrigin ?? 'no origin'}, and the view client writes to ${io.viewOrigin ?? 'no origin'}: the context there stays as it was` };
		}
		const binding = bindingOf(question);
		const write = (choice: typeof binding) => hosted(() => views.context(view, question.ref, question.spec.body, choice, picksOf(question, labels)));
		const bound = await write(binding);
		const answer = bound?.kind === 'refused' && binding && !inView(question.spec.answer) ? await write(undefined) : bound;
		if (!answer) return { kind: 'uncertain' };
		if (answer.kind === 'ok') return OK;
		return { kind: 'refused', code: 'server', reason: answer.kind === 'missing' ? `the view ${view} is missing on the view host` : answer.reason };
	}

	async function show(question: Question, recheck = false): Promise<Question> {
		const sent = sentOf(question);
		const { want, done, retryAt, recheckAt: before } = question.shown;
		const due = want > done || (recheck && before !== undefined && before <= now());
		if (!sent || !due || (retryAt !== undefined && retryAt > now())) return question;
		let call: Call;
		let plain: Call;
		try {
			call = renderEdit(question, labels, io.botUsername);
			plain = renderEdit(question, labels, io.botUsername, false);
		} catch (error) {
			return save(question, owing(apply(question, { type: 'shown', want, outcome: { kind: 'refused', code: 'server', reason: shapeRefusal(error).reason } })));
		}
		const startBy = now() + START_WINDOW;
		const mark = startBy + deadlineOf(call) + RECHECK_DELAY;
		const marked = await save(question, withRecheck(question, mark));
		let started = await requestMarked(call, startBy);
		if (isRefusal(started?.result) && !sameJson(call, plain)) started = await requestMarked(plain, startBy);
		if (!started) {
			return save(marked, withRecheck(apply(marked, { type: 'shown', want, outcome: { kind: 'uncertain' } }), before));
		}
		let outcome = unlessToken(started.result);
		let wrote = false;
		if (outcome.kind === 'ok' || outcome.kind === 'unchanged' || outcome.kind === 'refused') {
			const written = await writeContext(marked);
			wrote = written.kind === 'ok';
			const again = written.kind === 'uncertain' && marked.status !== 'closed';
			if (outcome.kind !== 'refused' || again) outcome = written;
		}
		let next = wrote ? settled(apply(marked, { type: 'shown', want, outcome })) : owing(apply(marked, { type: 'shown', want, outcome }));
		if (outcome.kind === 'uncertain') {
			const windowEnd = started.start + deadlineOf(call) + RECHECK_DELAY;
			next = withRecheck(next, Math.max(next.shown.recheckAt ?? 0, windowEnd));
		} else if (next.shown.recheckAt === mark) next = withRecheck(next, before);
		return save(marked, next);
	}

	function owing(question: Question): Question {
		return question.status === 'closed' && inView(question.spec.answer) ? { ...question, bindingOwed: true } : question;
	}

	function settled(question: Question): Question {
		const next = { ...question };
		delete next.bindingOwed;
		return next;
	}

	async function settle(question: Question): Promise<Question> {
		if (!question.bindingOwed) return question;
		const { views } = io;
		const view = question.spec.view;
		const binding = bindingOf(question);
		if (!views || view === undefined || !binding || question.viewOrigin !== io.viewOrigin || expired(question)) return save(question, settled(question));
		const answer = await hosted(() => views.context(view, question.ref, question.spec.body, binding, picksOf(question, labels)));
		return answer?.kind === 'ok' || expired(question) ? save(question, settled(question)) : question;
	}

	function stateWarnings(question: Question): Warning[] {
		const warnings: Warning[] = [];
		if (!sentOf(question)) {
			const way = !inView(question.spec.answer)
				? 'the first tap on its buttons reveals it'
				: question.status === 'closed'
					? 'it has no answer button, so ask again with a new ref'
					: 'it has no answer button, so close it and ask again';
			warnings.push({ code: 'unconfirmed-message', message: `no message of question ${question.ref} is known: ${way}` });
		}
		if (question.shown.error !== undefined) warnings.push({ code: 'not-shown', message: `the message does not show the state of question ${question.ref}: ${question.shown.error}` });
		return warnings;
	}

	function stated(question: Question, warnings: Warning[] = []): Outcome {
		const sent = sentOf(question);
		return { kind: 'ok', ...(sent ? { sent } : {}), ref: question.ref, status: statusOf(question), warnings: [...warnings, ...stateWarnings(question)] };
	}

	function held(question: Question, steps: Step[], warnings: Warning[]): Outcome {
		const sent = sentOf(question);
		let covered = sent?.files.length ?? 0;
		for (const [index, step] of steps.entries()) {
			if (step.role !== 'files' || !sent) continue;
			const count = step.call.files?.length ?? 0;
			if (covered < count) {
				const reason = `message ${sent.message} holds ${sent.files.length} of ${(question.spec.attach ?? []).length} files: files step ${index} was refused, lost its answer or still runs, and a retry sends no file again`;
				return { kind: 'partial', sent, ref: question.ref, failed: { step: index, class: 'uncertain', reason }, warnings: [...warnings, ...stateWarnings(question)] };
			}
			covered -= count;
		}
		return stated(question, warnings);
	}

	async function open(spec: Spec, steps: Step[], owned: Publishable[]): Promise<{ kind: 'ok'; files: Map<string, Publishable>; steps: Step[] } | Refused> {
		const attach = spec.attach ?? [];
		const files = new Map<string, Publishable>();
		if (attach.length === 0) return { kind: 'ok', files, steps };
		if (!io.files) return refused('shape', 'attach needs a file reader, and createChat was given none');
		const read = await io.files(attach.map((file) => file.path));
		if (read.kind === 'refused') return refused(read.code, read.reason);
		owned.push(...read.files);
		for (const [index, file] of attach.entries()) {
			const opened = read.files[index];
			if (!opened) return refused('shape', `the file reader returned no file for ${file.path}`);
			if (!files.has(file.path)) files.set(file.path, opened);
		}
		for (const file of attach) {
			const selected = files.get(file.path);
			const limit = kindOf(file) === 'photo' ? LIMITS.photo : fileLimit;
			if (selected && selected.size > limit) return refused('shape', `${file.path} has ${selected.size} bytes, more than ${limit}`);
		}
		const shapes = new Map<string, VideoShape>();
		for (const file of attach) {
			const selected = kindOf(file) === 'video' ? files.get(file.path) : undefined;
			if (!selected || shapes.has(file.path)) continue;
			const shape = await videoShape(selected);
			if (!shape) return refused('shape', `${file.path} names no width and height where an MP4 keeps them, and Telegram squeezes such a video into a square: convert it first, such as ffmpeg -i in.mp4 out.mp4`);
			shapes.set(file.path, shape);
		}
		return { kind: 'ok', files, steps: withShapes(steps, shapes) };
	}

	async function sendFiles(steps: Step[], files: Map<string, Publishable>, body: Sent, keep: (sent: Sent) => Promise<void>): Promise<{ sent: Sent; failed?: Extract<Outcome, { kind: 'partial' }>['failed'] }> {
		let sent = body;
		for (const [index, step] of steps.entries()) {
			if (step.role !== 'files') continue;
			const call = replyingTo(step.call, body.message);
			const opened: Record<string, Publishable> = {};
			for (const { field, path } of call.files ?? []) {
				const file = files.get(path);
				if (file) opened[field] = file;
			}
			const result = unlessToken(await requestRetrying(call, opened));
			const ids = result.kind === 'ok' ? messageIds(result.result) : undefined;
			if (!ids) return { sent, failed: { step: index, ...failure(result) } };
			sent = { ...sent, files: [...sent.files, ...ids] };
			await keep(sent);
		}
		return { sent };
	}

	function unsent(result: Exclude<CallClass, { kind: 'ok' | 'uncertain' }>): Refused {
		if (result.kind === 'refused') return refused(result.code, result.reason);
		if (result.kind === 'retry') return refused('busy', `the server asked to wait longer than ${RETRY_WINDOW / 1000} s`);
		return refused('server', 'the server answered the send as if it were an edit');
	}

	async function post(spec: Spec, steps: Step[], warnings: Warning[], topic: number | undefined): Promise<Outcome> {
		const [body] = steps;
		if (!body) throw new Error('render returned no body step');
		const owned: Publishable[] = [];
		try {
			const lacking = await groupRefusal(spec);
			if (lacking) return lacking;
			const opened = await open(spec, steps, owned);
			if (opened.kind === 'refused') return opened;
			const result = await requestRetrying(body.call);
			const message = result.kind === 'ok' ? messageIds(result.result)?.[0] : undefined;
			if (message === undefined) return result.kind === 'ok' || result.kind === 'uncertain' ? { kind: 'uncertain', reason: 'the body got no answer, it may have arrived' } : unsent(result);
			const sent: Sent = { chat, ...(topic !== undefined ? { topic } : {}), message, ...(result.kind === 'ok' ? dateOf(result.result) : {}), files: [], ...viewOf(spec), ...(spec.link ? { link: spec.link } : {}) };
			const done = await sendFiles(opened.steps, opened.files, sent, async () => {});
			return done.failed ? { kind: 'partial', sent: done.sent, failed: done.failed, warnings } : { kind: 'ok', sent: done.sent, warnings };
		} finally {
			await closeAll(owned);
		}
	}

	async function ask(asked: Question, steps: Step[], warnings: Warning[], needsListener: boolean, versionOf?: string): Promise<Outcome> {
		const { ref } = asked;
		const [body] = steps;
		if (!body) throw new Error('render returned no body step');
		const owned: Publishable[] = [];
		try {
			const first = await store.lock(questionKey(ref), async (): Promise<Outcome | { kind: 'sent'; sent: Sent; shown: Question; files: Map<string, Publishable>; steps: Step[] }> => {
				if ((await store.get(tombstoneKey(ref))) !== undefined) return refused('ref-conflict', `the ref ${ref} belonged to a question that is gone`);
				const { question: stored, held: taken } = await load(ref);
				if (taken) {
					if (stored?.chat !== chat || !sameJson(stored.spec, asked.spec)) return refused('ref-conflict', `the ref ${ref} belongs to another question${stored && stored.chat !== chat ? `, in chat ${stored.chat}` : ''}`);
					return (versionOf !== undefined ? await markAgain(versionOf, stored) : undefined) ?? held(stored, steps, warnings);
				}
				if (asked.status === 'closed') return refused('closed', 'expiresAt has passed');
				const settledAlready = versionOf !== undefined ? await replaceRefusal(versionOf, ref, await questionOf(versionOf)) : undefined;
				if (settledAlready) return settledAlready;
				const listener = await store.get(LISTENER_KEY);
				const { alive } = listenerStatus(listener, now());
				if (needsListener && !alive) return refused('no-listener', 'no listener is alive to receive the answer');
				if (alive && isShared(asked) && asked.spec.answer.type === 'choice' && !parseListener(listener)?.deciders) return refused('no-listener', 'the running listener is of an older version, which keeps one choice for everybody: restart telegram-agent-ui listen');
				const viewOnly = inView(asked.spec.answer);
				const lacking = await groupRefusal(asked.spec);
				if (lacking) return lacking;
				const tabbed = viewOnly ? asked : await bindTabs(asked);
				if ('kind' in tabbed) return tabbed;
				const opened = await open(asked.spec, steps, owned);
				if (opened.kind === 'refused') return opened;
				const named = await withPeople(tabbed);
				const bound = viewOnly ? await bindView(named) : named;
				if ('kind' in bound) return bound;
				let question = await save(undefined, bound);
				if (versionOf !== undefined) {
					let marked = false;
					try {
						const beaten = await mark(versionOf, ref);
						if (beaten) return beaten;
						marked = true;
					} finally {
						if (!marked) await store.delete(questionKey(ref));
					}
				}
				if (!viewOnly && (await writeContext(question)).kind !== 'ok') {
					question = await save(question, apply(question, { type: 'edit', body: question.spec.body }));
				}
				const { body: shown, table } = questionBody(question, labels);
				const asking = recommending(body, question);
				let result = await requestRetrying(showing(asking, shown).call);
				if (table && isRefusal(result)) result = await requestRetrying(showing(asking, question.spec.body).call);
				const message = result.kind === 'ok' ? messageIds(result.result)?.[0] : undefined;
				if (message === undefined) {
					if (result.kind !== 'ok' && result.kind !== 'uncertain') {
						await bury(ref);
						return unsent(result);
					}
					const reason =
						question.spec.answer.type === 'text'
							? 'the body got no answer: a text question without a known message cannot receive its answer, close it'
							: viewOnly
								? 'the body got no answer: a question answered in its view without a known message takes no answer, close it and ask again'
								: 'the body got no answer: the question stays sending until a tap on its buttons reveals its message';
					return { kind: 'uncertain', ref, reason };
				}
				const sent: Sent = { chat, ...(question.topic !== undefined ? { topic: question.topic } : {}), message, ...(result.kind === 'ok' ? dateOf(result.result) : {}), files: [], ref, ...viewOf(question.spec) };
				try {
					question = await save(question, apply(question, { type: 'sent', sent }));
					await store.set(indexKey(sent), ref);
					question = await show(question);
				} catch (error) {
					if (error instanceof TokenRefused) throw error;
					return { kind: 'uncertain', ref, reason: `message ${message} was sent, and storing it failed: ${describe(error)}` };
				}
				return { kind: 'sent', sent, shown: question, files: opened.files, steps: opened.steps };
			});
			const late = versionOf !== undefined && ['sent', 'ok', 'partial'].includes(first.kind) ? await replaced(versionOf) : [];
			if (first.kind !== 'sent') return 'warnings' in first ? { ...first, warnings: [...first.warnings, ...late] } : first;
			let latest = first.shown;
			const done = await sendFiles(first.steps, first.files, first.sent, async (sent) => {
				await store
					.lock(questionKey(ref), async () => {
						const { question } = await load(ref);
						if (question) latest = await save(question, apply(question, { type: 'sent', sent }));
					})
					.catch(() => {});
			});
			const all = [...warnings, ...stateWarnings(latest), ...late];
			return done.failed ? { kind: 'partial', sent: done.sent, ref, failed: done.failed, warnings: all } : { kind: 'ok', sent: done.sent, ref, status: statusOf(latest), warnings: all };
		} finally {
			await closeAll(owned);
		}
	}

	function versionIssue(old: string, ref: string): Refused | undefined {
		if (!REF.test(old)) return refused('shape', `the ref "${old}" is not 1 to 32 characters of [A-Za-z0-9_-]`);
		if (old === ref) return refused('shape', `question ${ref} cannot replace itself: leave out ref, or name a new one`);
		return isHookRef(old) ? refused('shape', `question ${old} belongs to a permission hook, which ends it itself`) : undefined;
	}

	async function successorOf({ replacedBy }: Question): Promise<Question | undefined> {
		const next = replacedBy !== undefined ? await questionOf(replacedBy) : undefined;
		return next?.status === 'closed' && next.answer === undefined && next.replacedBy === undefined ? undefined : next;
	}

	async function replaceRefusal(old: string, ref: string, question: Question | undefined): Promise<Refused | undefined> {
		if (!question) return refused('unknown-ref', `no question ${old} is stored`);
		const other = question.replacedBy !== ref ? await successorOf(question) : undefined;
		if (other) return refused('closed', `question ${other.ref} already replaces question ${old}: ${other.status === 'sending' ? `no message of it is known yet. If its send is over, close ${other.ref} and ask again` : `replace ${other.ref}`}`);
		if (question.status === 'sending') return refused('unconfirmed-message', `no message of question ${old} is known yet`);
		if (question.status === 'closed' || expired(question)) return refused('closed', `question ${old} is closed, so nothing waits to be replaced: ask without versionOf`);
		return question.status === 'answered' ? refused('closed', `question ${old} was answered with "${answerText(question.answer)}": act on it, then ask without versionOf`) : undefined;
	}

	const mark = (old: string, ref: string): Promise<Refused | undefined> =>
		store.lock(questionKey(old), async () => {
			const { question } = await load(old);
			const lacking = await replaceRefusal(old, ref, question);
			if (question && !lacking) await save(question, { ...question, replacedBy: ref });
			return lacking;
		});

	async function markAgain(old: string, next: Question): Promise<Refused | undefined> {
		if ((await questionOf(old))?.replacedBy === next.ref || (await store.get(tombstoneKey(old))) !== undefined) return undefined;
		return next.status === 'closed' ? refused('ref-conflict', `question ${next.ref} is closed and did not replace question ${old}`) : mark(old, next.ref);
	}

	async function replaced(old: string): Promise<Warning[]> {
		try {
			const question = await store.lock(questionKey(old), async () => {
				const { question } = await load(old);
				return question && retire(question);
			});
			if (!question) return [];
			const late: Warning[] = 'answer' in question && question.answer ? [{ code: 'replaced-answered', message: `question ${old} was answered with "${answerText(question.answer)}" before the new question replaced it` }] : [];
			const { want, done } = question.shown;
			const owed: Warning[] = question.status === 'closed' && want > done ? [{ code: 'not-shown', message: `Telegram did not confirm that the message of question ${old} says it was replaced: the next flush repeats the edit` }] : [];
			return [...late, ...owed, ...stateWarnings(question)];
		} catch (error) {
			if (error instanceof TokenRefused) throw error;
			return [{ code: 'not-shown', message: `question ${old} is still open, and the next flush closes it: ${describe(error)}` }];
		}
	}

	async function retire(question: Question): Promise<Question> {
		const next = question.status !== 'closed' ? await successorOf(question) : undefined;
		const sent = next && sentOf(next);
		if (!sent) return question;
		const place = sent.chat === question.chat ? undefined : await placeOf(sent.chat);
		const body = replacementBody(question.spec.body, replacement(question, { ...sent, ...(place !== undefined ? { place } : {}) }, labels));
		return settle(await show(await save(question, apply(question, { type: 'close', body }))));
	}

	async function placeOf(id: number): Promise<string | undefined> {
		if (!isGroup(id)) return io.botUsername !== undefined ? `@${io.botUsername}` : undefined;
		const found = await told({ method: 'getChat', payload: { chat_id: id } });
		return isRecord(found) && isString(found.title) && found.title.trim() !== '' ? groupPlace(found.title) : undefined;
	}

	async function send(spec: Spec, options: SendOptions = {}, button?: AppButton): Promise<Outcome> {
		const { topic, replyTo, meta, expiresAt, strict, dryRun, needsListener, versionOf } = options;
		if (!isRecord(spec)) return refused('shape', 'the spec is not an object');
		if (!optional(isInt)(topic)) return refused('shape', 'the topic is not an integer');
		if (replyTo !== undefined && !(isInt(replyTo) && replyTo > 0)) return refused('shape', 'replyTo is no message id');
		const asks = isQuestionSpec(spec);
		if (!asks && (options.ref !== undefined || meta !== undefined || expiresAt !== undefined || versionOf !== undefined)) return refused('shape', 'ref, meta, expiresAt and versionOf belong to a question, and the spec has no answer');
		const ref = asks ? (options.ref ?? randomId(8)) : undefined;
		const issue = versionOf !== undefined && ref !== undefined ? versionIssue(versionOf, ref) : undefined;
		if (issue) return issue;
		let rendered: { steps: Step[]; warnings: Warning[] };
		try {
			rendered = render(spec, { chat, ...(topic !== undefined ? { topic } : {}), ...(replyTo !== undefined ? { replyTo } : {}), ...(ref !== undefined ? { ref } : {}), ...origin, ...(io.botUsername !== undefined ? { botUsername: io.botUsername } : {}), labels });
		} catch (error) {
			return shapeRefusal(error);
		}
		const { steps, warnings } = rendered;
		if (strict && warnings.length > 0) return refused('shape', `strict: ${warnings.map((warning) => warning.message).join('; ')}`);
		for (const guard of io.guards ?? []) {
			const reason = guard(spec);
			if (reason !== undefined) return refused('guard', reason);
		}
		let asked: Question | undefined;
		if (asks && ref !== undefined) {
			try {
				asked = reduce(
					undefined,
					{ type: 'ask', spec, ref, chat, allow, ...origin, ...(topic !== undefined ? { topic } : {}), ...(expiresAt !== undefined ? { expiresAt } : {}), ...(meta !== undefined ? { meta } : {}) },
					{ now: now(), labels },
				).question;
			} catch (error) {
				return shapeRefusal(error);
			}
			if (!asked) throw new Error('ask left no question');
		}
		if (dryRun) {
			const lacking = versionOf !== undefined && ref !== undefined ? await replaceRefusal(versionOf, ref, await questionOf(versionOf)) : undefined;
			if (lacking) return lacking;
			const stranger = await mentionRefusal(spec.body, spec.attach);
			if (stranger) return stranger;
			const owned: Publishable[] = [];
			try {
				const opened = await open(spec, steps, owned);
				if (opened.kind === 'refused') return opened;
				const body = asked ? questionBody(asked, labels).body : spec.body;
				return { kind: 'dry', steps: opened.steps.map((step) => (step.role === 'body' ? showing(step, body) : step)), warnings };
			} finally {
				await closeAll(owned);
			}
		}
		return asked ? ask(asked, steps, warnings, needsListener === true, versionOf) : post(spec, button ? withAppButton(steps, button) : steps, warnings, topic);
	}

	async function editPlain(sent: Sent, body: Body): Promise<Outcome> {
		if (sent.view && sent.view.origin !== io.viewOrigin) return refused('origin', `the view origin ${sent.view.origin} is not the configured one`);
		if (sent.view && !VIEW_ID.test(sent.view.id)) return refused('shape', `the view id "${sent.view.id}" is not 22 base64url characters`);
		let call: Call;
		try {
			call = renderEdit({ sent, body }, labels, io.botUsername);
		} catch (error) {
			return shapeRefusal(error);
		}
		const result = unlessToken(await requestRetrying(call));
		if (result.kind === 'ok' || result.kind === 'unchanged') return { kind: 'ok', sent, warnings: [] };
		if (result.kind === 'uncertain') return { kind: 'uncertain', reason: 'the edit got no answer, it may have arrived' };
		return unsent(result);
	}

	async function edit(sent: Sent, body: Body): Promise<Outcome> {
		if (!isSent(sent)) return refused('shape', 'the sent message breaks its type');
		if (sent.chat !== chat) return refused('chat', `the message is in chat ${sent.chat}, and this chat is ${chat}`);
		if (!isBody(body)) return refused('shape', 'the body breaks its type');
		const stranger = await mentionRefusal(body);
		if (stranger) return stranger;
		const ref = sent.ref ?? (await indexed(sent));
		if (ref === undefined) return editPlain(sent, body);
		if (!REF.test(ref)) return refused('shape', `the ref "${ref}" is not 1 to 32 characters of [A-Za-z0-9_-]`);
		return store.lock(questionKey(ref), async () => {
			const { question } = await load(ref);
			if (!question) return refused('unknown-ref', `no question ${ref} is stored`);
			const known = sentOf(question);
			if (question.chat !== chat || (known && known.message !== sent.message)) return refused('unknown-ref', `message ${sent.message} is not the message of question ${ref}`);
			if (question.status === 'closed') return refused('closed', `question ${ref} is closed`);
			let next: Question;
			try {
				next = apply(question, { type: 'edit', body });
			} catch (error) {
				return shapeRefusal(error);
			}
			return stated(await show(await save(question, next)));
		});
	}

	async function receives(question: Question): Promise<boolean> {
		if (io.onAnswer) return true;
		const listener = await store.get(LISTENER_KEY);
		return parseListener(listener)?.corrections === true && pushes(listener, question.meta, now());
	}

	const answerable = async (question: Question | undefined) => (question?.correctable && !(await receives(question)) ? apply(question, { type: 'close' }) : question);

	async function close(ref: string, body?: Body, { answer }: { answer?: string } = {}): Promise<Outcome> {
		if (!isString(ref) || !REF.test(ref)) return refused('shape', `the ref "${String(ref)}" is not 1 to 32 characters of [A-Za-z0-9_-]`);
		if (body !== undefined && !isBody(body)) return refused('shape', 'the body breaks its type');
		const stranger = body && (await mentionRefusal(body));
		if (stranger) return stranger;
		return store.lock(questionKey(ref), async () => {
			const { question } = await load(ref);
			if (!question) return refused('unknown-ref', `no question ${ref} is stored`);
			let next: Question;
			try {
				next = apply(question, { type: 'close', ...(body !== undefined ? { body } : {}), ...((await receives(question)) ? { correctable: true } : {}), ...(answer !== undefined ? { mark: answer } : {}) });
			} catch (error) {
				return shapeRefusal(error);
			}
			const joined = body && (await mentionRefusal(questionBody(next, labels, false).body));
			if (joined) return { ...joined, reason: `${joined.reason}. The closed message holds the result and the folded question. A close without a result works` };
			return stated(await settle(await show(await save(question, next))));
		});
	}

	async function channelRefusal(): Promise<Refused | undefined> {
		if (!isGroup(chat)) return undefined;
		const found = await told({ method: 'getChat', payload: { chat_id: chat } });
		const type = isRecord(found) ? found.type : undefined;
		if (type === 'group' || type === 'supergroup') return undefined;
		if (type === 'channel') return refused('chat', `chat ${chat} is a channel, where Telegram does not tell the posts of this bot from the posts of others: nothing was deleted`);
		return refused('server', `Telegram did not say what kind of chat ${chat} is: nothing was deleted`);
	}

	async function questionRefusal(messages: number[]): Promise<Refused | undefined> {
		const open: string[] = [];
		for (const key of await store.list('q:')) {
			const question = parseQuestion(await store.get(key));
			const sent = question && sentOf(question);
			if (!sent || sent.chat !== chat || !messages.includes(sent.message)) continue;
			if (isHookRef(question.ref)) return refused('shape', `message ${sent.message} belongs to a permission hook, which alone changes it: nothing was deleted`);
			if (question.status !== 'closed') open.push(`message ${sent.message} is question ${question.ref}, which is not closed`);
		}
		return open.length > 0 ? refused('open-question', `${open.join(', ')}: nothing was deleted, close the question first`) : undefined;
	}

	async function remove(messages: number[], options: { dryRun?: boolean } = {}): Promise<Deletion> {
		if (!arrayOf(isMessageId)(messages) || messages.length === 0) return refused('shape', 'delete needs one or more message ids, each a positive number');
		const named = [...new Set(messages)];
		const kept = (await questionRefusal(named)) ?? (await channelRefusal());
		if (kept) return kept;
		const found = { own: [] as number[], foreign: [] as number[], missing: [] as number[] };
		for (const message of named) {
			const probed = unlessToken(await requestRetrying(probeCall(chat, message)));
			const ownership = ownershipOf(probed);
			if (ownership) {
				found[ownership].push(message);
				continue;
			}
			const unknown = `Telegram did not say who sent message ${message}`;
			if (probed.kind === 'uncertain') return { kind: 'uncertain', reason: `${unknown}: nothing was deleted` };
			if (probed.kind === 'retry') return refused('busy', `the server asked to wait longer than ${RETRY_WINDOW / 1000} s: nothing was deleted`);
			return refused('server', `${unknown}${probed.kind === 'refused' ? `, it answered "${probed.reason}"` : ''}: nothing was deleted`);
		}
		const { own, foreign, missing } = found;
		if (foreign.length > 0) return refused('forbidden', `this bot did not send ${foreign.map((message) => `message ${message}`).join(', ')}: nothing was deleted`);
		if (options.dryRun) return { kind: 'dry', messages: own, missing };
		const deleted: number[] = [];
		const failed: UndeletedMessage[] = [];
		for (const message of own) {
			const result = await requestRetrying(deleteCall(chat, message));
			if (result.kind === 'ok') deleted.push(message);
			else if (isGone(result)) missing.push(message);
			else if (result.kind === 'uncertain') failed.push({ message, class: 'uncertain', reason: 'the server gave no answer' });
			else failed.push({ message, ...failure(result) });
		}
		return failed.length > 0 ? { kind: 'partial', deleted, missing, failed } : { kind: 'ok', deleted, missing };
	}

	async function handle(update: Update): Promise<Handled> {
		const at = locate(update);
		if (!at) return { kind: 'ignored' };
		let ref: string | undefined;
		if ('button' in at) ref = at.ref;
		else {
			const entry = await store.get(indexKey({ chat: at.chat, message: at.replyTo }));
			ref = isString(entry) ? entry : (at.ref ?? (await indexed({ chat: at.chat, message: at.replyTo })));
		}
		if (ref === undefined || !REF.test(ref)) return { kind: 'ignored' };
		const key = questionKey(ref);
		return store.lock(key, async () => {
			const { question } = await load(ref);
			const result = reduce(await answerable(question), { type: 'input', update }, { now: now(), labels, replies: io.replies === true });
			const current = result.question ? await save(question, result.question) : undefined;
			if (current) await index(current);
			for (const call of result.calls) unlessToken(await request(call));
			if (current) await show(current);
			return result.handled ?? { kind: 'ignored' };
		});
	}

	async function choose(choice: StoredChoice): Promise<Handled> {
		if (!isRecord(choice) || !isString(choice.ref) || !REF.test(choice.ref) || !isString(choice.view)) throw new ShapeError('the stored choice breaks its type');
		const { ref, view, id, user, index, at, asked, comment } = choice;
		return store.lock(questionKey(ref), async () => {
			const { question } = await load(ref);
			if (question && question.spec.view !== view) return { kind: 'stale', reason: 'unknown' };
			if (question && asked !== undefined && asked !== (await askedOf(question.spec.body, bindingOf(question)?.options))) return { kind: 'stale', reason: 'unknown' };
			const result = reduce(await answerable(question), { type: 'choice', id, user, index, at, ...(comment !== undefined ? { comment } : {}) }, { now: now(), labels });
			const current = result.question ? await save(question, result.question) : undefined;
			if (current) await show(current);
			return result.handled ?? { kind: 'ignored' };
		});
	}

	async function seated(ref: string, user: number | undefined, change: (question: Question, id: number) => Outcome | Promise<Outcome>): Promise<Outcome> {
		if (!isString(ref) || !REF.test(ref)) return refused('shape', `the ref "${String(ref)}" is not 1 to 32 characters of [A-Za-z0-9_-]`);
		return store.lock(questionKey(ref), async () => {
			const { question } = await load(ref);
			if (!question) return refused('unknown-ref', `no question ${ref} is stored`);
			const { allow } = question;
			if (isHookRef(ref)) return refused('shape', `the ref ${ref} belongs to a permission hook, which takes only the tap of the user`);
			if (question.spec.answer.type === 'text') return refused('shape', `question ${ref} takes a text answer, which has no option to pick`);
			if (question.status === 'closed' || expired(question)) return refused('closed', `question ${ref} is closed`);
			if (!sentOf(question)) return refused('unconfirmed-message', `no message of question ${ref} is known yet`);
			const id = user ?? (allow.length === 1 ? allow[0] : undefined);
			if (id === undefined) return refused('shape', `name the user, since ${allow.length} may answer question ${ref}: ${allow.join(', ')}`);
			return allow.includes(id) ? change(question, id) : refused('forbidden', `user ${id} is none of the users who may answer question ${ref}: ${allow.join(', ')}`);
		});
	}

	async function personOf(question: Question, id: number): Promise<User> {
		const known = [...choicesOf(question).map(({ by }) => by), ...(question.people ?? [])].find((user) => user.id === id && isNamed(user));
		return known ?? (await namedOf(id)) ?? { id };
	}

	async function pick(ref: string, options: PickOptions): Promise<Outcome> {
		if (!isRecord(options) || !isString(options.label) || !optional(isString)(options.comment)) return refused('shape', 'pick needs the label of an option, and a comment is a string');
		const { label } = options;
		const comment = options.comment?.trim();
		if (comment !== undefined && (comment === '' || comment.length > SHAPE.comment)) return refused('shape', `a comment has 1 to ${SHAPE.comment} characters`);
		return seated(ref, options.user, async (question, id) => {
			const { answer } = question.spec;
			const offered = answer.type === 'choice' ? answer.options.map((option) => option.label) : [];
			const index = offered.indexOf(label);
			if (index < 0) return refused('shape', `question ${ref} has no option "${label}", its options are ${offered.map((option) => `"${option}"`).join(', ')}`);
			const held = choicesOf(question).find(({ by }) => by.id === id)?.answer;
			if (held?.index === index && (!held.entered || held.comment === comment)) return stated(question);
			const user = await personOf(question, id);
			const result = reduce(question, { type: 'choice', id: randomId(22), user, index, at: now(), ...(comment !== undefined ? { comment } : {}), entered: true }, { now: now(), labels });
			const { handled } = result;
			if (!result.question || handled?.kind === 'stale') return refused('closed', handled?.kind === 'stale' && handled.reason === 'repeat' ? `question ${ref} takes one answer, and has it` : `question ${ref} is closed`);
			return stated(await show(await save(question, result.question)));
		});
	}

	function unpick(ref: string, options: { user?: number } = {}): Promise<Outcome> {
		return seated(ref, options.user, async (question, id) => {
			if (!choicesOf(question).some(({ by, answer }) => by.id === id && answer.entered)) return refused('shape', `question ${ref} holds no entered choice of user ${id}, and a choice the person made stays`);
			return stated(await show(await save(question, apply(question, { type: 'clear', user: id }))));
		});
	}

	function delivered(question: Question): Delivered | undefined {
		if (question.status !== 'answered' && question.status !== 'closed') return undefined;
		const { ref, seq, answer, by, answeredAt, previous, meta } = question;
		if (!answer || !by || answeredAt === undefined) return undefined;
		return { kind: 'answered', ref, seq, answer, by: identity(question, by), at: answeredAt, ...(previous ? { previous } : {}), ...votesOf(question), ...(meta !== undefined ? { meta } : {}), delivery: deliveryKey(question) };
	}

	async function baselines(restart: boolean): Promise<Record<string, number>> {
		if (!restart) return (await readRenewed(store)).answers;
		const owed: { key: string; attempts: number }[] = [];
		for (const key of await store.list('q:')) {
			const question = parseQuestion(await store.get(key));
			if (question && question.delivery.seq < question.seq) owed.push({ key: deliveryKey(question), attempts: question.delivery.attempts });
		}
		return (await renew(store, 'answers', owed)).answers;
	}

	async function repair(ref: string, baseline: Record<string, number>): Promise<Delivered | undefined> {
		if ((await store.get(tombstoneKey(ref))) !== undefined) {
			await store.delete(questionKey(ref));
			return undefined;
		}
		const loaded = (await load(ref)).question;
		if (!loaded) return undefined;
		let question = loaded;
		if ((question.status !== 'closed' || question.correctable) && expired(question)) {
			question = await save(question, apply(question, { type: 'delivered', seq: question.delivery.seq }));
		}
		await index(question);
		question = await settle(await show(await retire(question), true));
		const owed = question.delivery.seq < question.seq && !spent(question.delivery.attempts, baseline[deliveryKey(question)]);
		return io.onAnswer && owed ? delivered(question) : undefined;
	}

	async function deliver(answer: Delivered, onAnswer: (answer: Delivered) => Promise<void>): Promise<void> {
		let error: string | undefined;
		try {
			await onAnswer(answer);
		} catch (thrown) {
			error = describe(thrown);
		}
		await store.lock(questionKey(answer.ref), async () => {
			const { question } = await load(answer.ref);
			if (question) await save(question, apply(question, { type: 'delivered', seq: answer.seq, ...(error !== undefined ? { error } : {}) }));
		});
	}

	async function pass(restart: boolean): Promise<unknown[]> {
		const errors: unknown[] = [];
		const baseline = io.onAnswer ? await baselines(restart) : {};
		for (const key of await store.list('q:')) {
			try {
				const owed = await store.lock(key, () => repair(key.slice(2), baseline));
				if (owed && io.onAnswer) await deliver(owed, io.onAnswer);
			} catch (error) {
				if (error instanceof TokenRefused) throw error;
				errors.push(error);
			}
		}
		return errors;
	}

	let running: Promise<void> | undefined;
	let again = false;
	let restartNext = false;
	function flush(options: { restart?: boolean } = {}): Promise<void> {
		again = true;
		if (options.restart) restartNext = true;
		running ??= (async () => {
			try {
				const errors: unknown[] = [];
				while (again) {
					again = false;
					const restart = restartNext;
					restartNext = false;
					errors.push(...(await pass(restart)));
				}
				if (errors.length > 0) throw errors[0];
			} finally {
				running = undefined;
			}
		})();
		return running;
	}

	async function wait(ref: string, options: { seconds?: number } = {}): Promise<Waited> {
		const seconds = options.seconds ?? WAIT_SECONDS.default;
		if (typeof seconds !== 'number' || Number.isNaN(seconds)) throw new ShapeError('seconds is not a number');
		const deadline = Date.now() + Math.min(Math.max(seconds, 0), WAIT_SECONDS.most) * 1000;
		for (;;) {
			const question = await questionOf(ref);
			const listener = listenerStatus(await store.get(LISTENER_KEY), now());
			if (!question || question.status === 'answered' || question.status === 'closed') {
				const answer = question && 'answer' in question ? question.answer : undefined;
				const by = question && 'by' in question ? question.by : undefined;
				return { status: question?.status === 'answered' ? 'answered' : 'closed', ...(answer ? { answer } : {}), ...(question && by ? { by: identity(question, by) } : {}), ...(question ? votesOf(question) : {}), listener };
			}
			const left = deadline - Date.now();
			if (!listener.alive || left <= 0) return { status: 'pending', ...votesOf(question), listener };
			await sleep(Math.min(WAIT_POLL, left));
		}
	}

	const made: Chat = {
		send: (spec, options) => send(spec, options),
		edit,
		close,
		delete: remove,
		handle,
		choose,
		pick,
		unpick,
		wait,
		flush,
		get: questionOf,
		updates: UPDATES,
	};
	appSenders.set(made, (body, button, options) => send({ body }, options, button));
	return made;
}
