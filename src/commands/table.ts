import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { within } from '../chat/calls.ts';
import { deliveryKey, questionKey } from '../chat/create.ts';
import { attemptsSince, LISTENER_KEY, listenerStatus, parseListener, pushes, spent } from '../chat/listener.ts';
import { choice, message, text, yesNo } from '../core/builders.ts';
import { isBool, isRecord, isString, optional } from '../core/check.ts';
import { isSent } from '../core/guards.ts';
import { mergeLabels } from '../core/labels.ts';
import { parseQuestion } from '../core/parse.ts';
import { bindingOf, inView } from '../core/render.ts';
import { HOOK_REF_PREFIX, isHookRef, LIMITS, REF, VIEW_ID } from '../core/shape.ts';
import type { Attachment, Option, Outcome, PreparedView, Question, TabRole, ViewClient, Warning } from '../core/types.ts';
import { openPublishable, typeOf } from '../files/roots.ts';
import { CHAT_DESCRIPTION, isAdmin, isChatName, setChatDescription, setChatPhoto } from '../telegram/chats.ts';
import { fetchFile, type FileSource } from '../telegram/fetch-file.ts';
import { CURSOR_KEY, listen, parseCursor } from '../telegram/listen.ts';
import { MESSAGE_PREFIX, parseStoredMessage, type StoredMessage, storedKey } from '../telegram/messages.ts';
import { pin } from '../telegram/pin.ts';
import { type ReactResult, react } from '../telegram/react.ts';
import { createTopic, setTopicIcon, type TopicRefused, type TopicUncertain, topicIcons, topicMode } from '../telegram/topics.ts';
import { parseStoredUpdate, type StoredUpdate, UPDATE_ATTEMPTS, UPDATE_PREFIX } from '../telegram/updates.ts';
import { VIEW_TTL } from '../view/client.ts';
import { prepareView, type TabInput } from '../view/prepare.ts';
import { findBrowser, shotsOf } from '../view/shots.ts';
import { boundTabs as contextTabs, isBinding, isMediaType, isPicks, isTabRole, optionTabs, sameTabs } from '../view/stored.ts';
import { projectOf } from '../files/project.ts';
import { apiUrlOf, changeConfig, type Config, KEY_NAMES, localFilesOf, readConfig } from './config.ts';
import { viewDeploy } from './deploy.ts';
import { denial, HOOK_CLIENTS, HOOK_SECONDS, notification, permissionRequest } from './hook.ts';
import { hookInit } from './hook-init.ts';
import { init } from './init.ts';
import { labelsOf } from './labels.ts';
import { MCP_CLIENTS, mcpInit } from './mcp-init.ts';
import { miniAppOf } from './mini-app.ts';
import { type InputOf, inputIssue, isInput, type Param, usage } from './params.ts';
import { chatOfMessage, chatOfQuestion, own, recipient, requireHeard, routeOf } from './recipient.ts';
import { done, Failed, type Failure, failed, failureOf, fromOutcome, type Result } from './result.ts';
import { MINUTES } from '../secret/form.ts';
import { secretAsk, secretForget, secretWait } from './secret.ts';
import { type Context, openSession, type Session } from './session.ts';
import { runShell } from './shell.ts';

export type Command = {
	name: string;
	description: string;
	tool?: string;
	params: readonly Param[];
	invoke(raw: unknown, context: Context): Promise<Result>;
	failClosed?: (failure: Failure) => Record<string, unknown>;
};

function command<const Ps extends readonly Param[]>(spec: {
	name: string;
	description: string;
	tool?: string;
	params: Ps;
	run(input: InputOf<Ps>, context: Context): Promise<Result>;
	failClosed?: (failure: Failure) => Record<string, unknown>;
}): Command {
	const { name, description, tool, params, failClosed } = spec;
	return {
		name,
		description,
		...(tool !== undefined ? { tool } : {}),
		...(failClosed ? { failClosed } : {}),
		params,
		async invoke(raw, context) {
			if (!isInput(params, raw)) return failed({ error: 'usage', message: `${inputIssue(params, raw) ?? 'the input breaks its schema'}. Usage: ${usage(name, params)}` });
			try {
				return await spec.run(raw, { ...context, command: name });
			} catch (error) {
				return failed(failureOf(error));
			}
		},
	};
}

const BODY = { name: 'body', type: 'string', required: true, description: 'The message in Markdown.', cli: { positional: true, file: true } } as const;
const VIEW = {
	name: 'view',
	type: 'string',
	description: 'The id that view put printed: the message gets a button that opens the view. An option whose label equals a tab label can also be picked in the view, on that tab, and opens it once it is picked.',
} as const;
const ANSWER_IN = {
	name: 'answerIn',
	type: ['chat', 'view'],
	description: 'Where the user picks: chat (the default), by buttons on the message and, for options whose labels are tabs of --view, also by the button in the view, or view, by that button alone. view needs --view and a tab for each option.',
	cli: { label: 'chat|view' },
} as const;
const TABS = {
	name: 'tabs',
	type: 'json',
	many: true,
	required: true,
	description:
		'The tabs in order, each { label, file, caption?, role?, recommended? }: a file below the roots, as an absolute path for an MCP client. A .md, .diff, .patch or .html file is a tab of its own. A png, jpg, jpeg, webp, gif or mp4 file is one picture of a gallery tab: the entries of one label form one gallery in order, and caption is the text below its picture. In a view that asks for a choice every tab has a role: option for one the user can choose, comparison for one that only shows, such as the state today. The view puts A, B, C before the options in order, so a label holds the name alone, and marks the option with recommended: true.',
	schema: {
		type: 'object',
		properties: {
			label: { type: 'string' },
			file: { type: 'string' },
			caption: { type: 'string' },
			role: { type: 'string', enum: ['option', 'comparison'], description: 'Whether the user can choose the tab. Every tab has one, or none has.' },
			recommended: { type: 'boolean', description: 'true on the one option you recommend.' },
		},
		required: ['label', 'file'],
		additionalProperties: false,
	},
	cli: { flag: 'tab', pair: ['label', 'file'], more: true },
} as const;
const TAB_JSON = { name: 'tabs', type: 'json', many: true, description: `One tab as JSON, in place of --tab. ${TABS.description}`, cli: { only: true, flag: 'tab-json', label: 'entry' } } as const;
const TOPIC = {
	name: 'topic',
	type: 'integer',
	description: 'The id of a topic of the private chat, as topic create printed it: the message goes into that topic. Needs topic mode, which info shows.',
	cli: { label: 'id' },
} as const;
const REPLY_TO = { name: 'replyTo', type: 'integer', description: 'The id of a message of the chat: the new message goes out as a reply to it.', cli: { label: 'message id' } } as const;
const FILES = {
	name: 'files',
	type: 'string',
	many: true,
	description:
		'A file below the roots that goes out as a reply to the message, 1 to 10 of them, as an absolute path for an MCP client: png, jpg, jpeg and webp as photos, mp4 as videos, any other file as a document. 2 or more photos and videos form one album, 2 or more documents another.',
	cli: { flag: 'file', label: 'path' },
} as const;
const LABELS = {
	name: 'labels',
	type: 'string',
	many: true,
	description:
		'A label for each file, in the order of the files, for pictures the user compares: "<tag>" or "<tag>: <title>", with a tag of 1 to 12 characters and a title of up to 40. It stands in a band below the picture, grey for Before, green for After, and a colour of its own for each tag that ends in A to E or 1 to 5. Every file is then a png or jpg.',
	cli: { flag: 'label', label: 'tag: title' },
} as const;
const CHAT = { name: 'chat', type: 'string', description: 'The name of a chat in chats of the config. Without it, and without home, the chat is the group of the project of this directory, else the home chat. info prints it as sendsTo.', cli: { label: 'name' } } as const;
const HOME = { name: 'home', type: 'boolean', description: 'Takes the home chat, also in a directory whose project has a group.' } as const;
const STRICT = { name: 'strict', type: 'boolean', description: 'Turns every warning into a refusal before anything is sent.' } as const;
const DRY_RUN = { name: 'dryRun', type: 'boolean', description: 'Prints what would be sent and the roots files would come from, and sends nothing.' } as const;

const placeOf = (input: { topic?: number; replyTo?: number }) => ({ ...(input.topic !== undefined ? { topic: input.topic } : {}), ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}) });

const replyIn = (input: { replyTo?: number }) => (input.replyTo !== undefined ? `message ${input.replyTo}` : undefined);

const DAY = 86_400_000;
const TOPIC_MODE_WAIT = 5_000;

const report = (context: Context, warnings: Warning[]) => {
	for (const warning of warnings) context.log(`warning ${warning.code}: ${warning.message}`);
};

function viewsOf(session: Session): ViewClient {
	if (session.views) return session.views;
	if (session.config.views.origin === undefined) throw new Failed({ error: 'no-view-host', message: 'no view host is deployed: a message cannot open a view yet. A person runs telegram-agent-ui view deploy' });
	throw new Failed({ error: 'no-view-host', message: `the upload key ${KEY_NAMES.upload} of the view host is missing: a person runs telegram-agent-ui view deploy` });
}

function viewHost(session: Session, view: string | undefined): { view?: string } {
	if (view === undefined) return {};
	viewsOf(session);
	return { view };
}

async function tabsOf(views: ViewClient, view: string): Promise<{ tabs: string[]; options?: string[] }> {
	const found = await views.has(view).catch(() => undefined);
	return found?.kind === 'present' ? found : { tabs: [] };
}

const named = (labels: string[]) => labels.map((label) => `"${label}"`).join(', ');

/** The warning for options that match no tab of a view with several, unless every tab only shows something, and for a pick between tabs without roles. */
function optionsWarning({ tabs, options }: { tabs: string[]; options?: string[] }, asked: Option[]): Warning[] {
	if (tabs.length < 2 || options?.length === 0) return [];
	if (asked.every((option) => option.tab === undefined))
		return [
			{
				code: 'options-not-tabs',
				message: `no option is a tab of the view, and its tabs are ${named(tabs)}. A view holds one decision: its options carry the labels of its tabs, and a tab that only shows something has the role comparison. Ask each further decision as a question of its own, with a view of its own`,
			},
		];
	if (options === undefined)
		return [
			{
				code: 'tabs-without-roles',
				message: `the tabs ${named(tabs)} have no role, so the view shows no letters and marks no recommended option. Publish the view again with the role option or comparison on every tab and recommended on the option you recommend, with --tab-json on the CLI. The view adds the letters A, B, C: a label holds the name alone`,
			},
		];
	return [];
}

const boundTabs = (question: Question): string[] => (question.spec.answer.type === 'choice' ? question.spec.answer.options.flatMap((option) => (option.tab === option.label ? [option.label] : [])) : []);

async function openBindings(store: Session['store'], id: string): Promise<{ ref: string; tabs: string[]; expiresAt?: number }[]> {
	const found: { ref: string; tabs: string[]; expiresAt?: number }[] = [];
	for (const key of await store.list('q:')) {
		const question = parseQuestion(await store.get(key));
		const binding = question && question.status !== 'closed' && question.spec.view === id && inView(question.spec.answer) ? bindingOf(question) : undefined;
		if (!question || !binding) continue;
		found.push({ ref: question.ref, tabs: binding.options.map((option) => option.tab), ...(question.expiresAt !== undefined ? { expiresAt: question.expiresAt } : {}) });
	}
	return found;
}

const hookRefused = (ref: string) => failed({ error: 'refused', code: 'shape', message: `the ref ${ref} belongs to a permission hook, which alone reads and changes its question` });

async function isHookMessage(store: Session['store'], at: { chat: number; message: number }): Promise<boolean> {
	for (const key of await store.list(`q:${HOOK_REF_PREFIX}`)) {
		const question = parseQuestion(await store.get(key));
		const sent = question && 'sent' in question ? question.sent : undefined;
		if (sent && sent.chat === at.chat && sent.message === at.message) return true;
	}
	return false;
}

type OptionInput = string | { label: string; tab?: string };
const isOptionInput = (value: unknown): value is OptionInput =>
	isString(value) || (isRecord(value) && Object.keys(value).every((key) => key === 'label' || key === 'tab') && isString(value.label) && optional(isString)(value.tab));

type TabEntry = { label: string; file: string; caption?: string; role?: TabRole; recommended?: boolean };
const TAB_FIELDS = new Set(['label', 'file', 'caption', 'role', 'recommended']);
const isTab = (value: unknown): value is TabEntry =>
	isRecord(value) && isString(value.label) && isString(value.file) && optional(isString)(value.caption) && optional(isTabRole)(value.role) && optional(isBool)(value.recommended) && Object.keys(value).every((key) => TAB_FIELDS.has(key));

function tabInputs(entries: readonly TabEntry[], context: Context): { ok: true; tabs: TabInput[] } | { ok: false; failure: Failure } {
	const tabs: TabInput[] = [];
	const galleries = new Map<string, { gallery: { path: string; caption?: string }[]; marks: string }>();
	for (const { label, file, caption, role, recommended } of entries) {
		const marked = { ...(role !== undefined ? { role } : {}), ...(recommended !== undefined ? { recommended } : {}) };
		if (!isAbsolute(file) && context.cwd === undefined) return { ok: false, failure: { error: 'usage', message: `the file of tab "${label}" needs an absolute path` } };
		const path = resolve(context.cwd ?? '/', file);
		if (!isMediaType(typeOf(path))) {
			if (caption !== undefined) return { ok: false, failure: { error: 'usage', message: `tab "${label}": a caption belongs to a png, jpg, jpeg, webp, gif or mp4 file of a gallery, and ${file} is none` } };
			tabs.push({ label, content: { file: path }, ...marked });
			continue;
		}
		const marks = JSON.stringify([role, recommended === true]);
		let tab = galleries.get(label);
		if (!tab) {
			tab = { gallery: [], marks };
			galleries.set(label, tab);
			tabs.push({ label, content: { gallery: tab.gallery }, ...marked });
		}
		if (tab.marks !== marks) return { ok: false, failure: { error: 'usage', message: `the files of tab "${label}" name different values of role or recommended: give each file of a gallery the same` } };
		tab.gallery.push({ path, ...(caption !== undefined ? { caption } : {}) });
	}
	return { ok: true, tabs };
}

function attachOf(paths: readonly string[] | undefined, context: Context): { attach?: Attachment[] } {
	if (paths === undefined) return {};
	return {
		attach: paths.map((path) => {
			if (!isAbsolute(path) && context.cwd === undefined) throw new Failed({ error: 'usage', message: `the file ${path} needs an absolute path` });
			return { path: resolve(context.cwd ?? '/', path) };
		}),
	};
}

const dry = (outcome: Extract<Outcome, { kind: 'dry' }>, session: Session) => ({
	dryRun: true,
	steps: outcome.steps,
	warnings: outcome.warnings,
	roots: session.roots,
	files: outcome.steps.flatMap((step) => (step.call.files ?? []).map((file) => file.path)),
});

async function nextOf(session: Session, ref: string | undefined): Promise<'push' | 'wait'> {
	if (ref === undefined) return 'wait';
	return pushes(await session.store.get(LISTENER_KEY), (await session.chat.get(ref))?.meta, Date.now()) ? 'push' : 'wait';
}

const info = command({
	name: 'info',
	description:
		'Prints the config, the bot, the project of this directory and the chat it sends to, the roots, the listener, the open, unconfirmed and undelivered questions, the undelivered messages, the refused and undelivered updates, topic mode and the view host.',
	tool: 'get_status',
	params: [{ name: 'json', type: 'boolean', description: 'Prints JSON, which every command does.', cli: { only: true } }],
	async run(_input, context) {
		const session = await openSession(context);
		const { config, store, where } = session;
		const raw = await store.get(LISTENER_KEY);
		const record = parseListener(raw);
		const questions: Question[] = [];
		for (const key of await store.list('q:')) {
			const question = parseQuestion(await store.get(key));
			if (question && !isHookRef(question.ref)) questions.push(question);
		}
		const messages: StoredMessage[] = [];
		for (const key of await store.list(MESSAGE_PREFIX)) {
			const stored = parseStoredMessage(await store.get(key));
			if (stored) messages.push(stored);
		}
		const receipts: StoredUpdate[] = [];
		for (const key of await store.list(UPDATE_PREFIX)) {
			const stored = parseStoredUpdate(await store.get(key));
			if (stored) receipts.push(stored);
		}
		const cursor = parseCursor(await store.get(CURSOR_KEY));
		const topics = await within(
			topicMode(session.call).catch(() => undefined),
			TOPIC_MODE_WAIT,
			undefined,
		);
		const localFiles = context.env.TELEGRAM_AGENT_UI_FAKE ? undefined : context.env.TELEGRAM_AGENT_UI_LOCAL_FILES || config.localFiles;
		const refs = (keep: (question: Question) => boolean) => questions.filter(keep).map((question) => question.ref);
		const answerBase = (question: Question) => record?.renewed?.answers[deliveryKey(question)];
		const messageBase = (stored: StoredMessage) => record?.renewed?.messages[storedKey(stored)];
		const apiUrl = context.env.TELEGRAM_AGENT_UI_FAKE ? undefined : apiUrlOf(context.env, config);
		return done({
			config: where.config,
			bot: config.bot,
			chat: config.chat,
			...(config.chats ? { chats: config.chats } : {}),
			...(await routeOf(context, config)),
			users: config.users,
			...(apiUrl !== undefined ? { apiUrl } : {}),
			...(localFiles !== undefined ? { localFiles } : {}),
			topics: topics ?? null,
			store: where.store,
			roots: session.roots,
			listener: { ...listenerStatus(raw, Date.now()), ...(record ? { heartbeat: record.heartbeat } : {}), ...(record?.push ? { answerCommand: record.push } : {}) },
			questions: {
				open: refs((question) => question.status === 'open' || question.status === 'answered'),
				sending: refs((question) => question.status === 'sending'),
				unconfirmed: refs((question) => !('sent' in question && question.sent)),
				undelivered: questions
					.filter((question) => question.delivery.seq < question.seq && spent(question.delivery.attempts, answerBase(question)))
					.map((question) => ({ ref: question.ref, seq: question.seq, attempts: attemptsSince(question.delivery.attempts, answerBase(question)), ...(question.delivery.error !== undefined ? { error: question.delivery.error } : {}) })),
				notShown: questions.flatMap(({ ref, shown }) => (shown.error !== undefined ? [{ ref, error: shown.error }] : [])),
			},
			messages: {
				pending: messages.length,
				undelivered: messages
					.filter((stored) => spent(stored.attempts, messageBase(stored)))
					.map((stored) => ({ chat: stored.chat, message: stored.message.message, update: stored.update, attempts: attemptsSince(stored.attempts, messageBase(stored)), ...(stored.error !== undefined ? { error: stored.error } : {}) })),
			},
			updates: {
				refused: cursor?.refused ?? 0,
				pending: receipts.length,
				undelivered: receipts
					.filter((stored) => stored.attempts >= UPDATE_ATTEMPTS)
					.map(({ key, epoch, updateId, attempts, retryAt, error }) => ({ key, epoch, updateId, attempts, ...(retryAt !== undefined ? { retryAt } : {}), ...(error !== undefined ? { error: session.scrub(error) } : {}) })),
			},
			viewHost: config.views.origin !== undefined ? { origin: config.views.origin, ...(await miniAppOf(session.call, config, config.views.origin)) } : null,
		});
	},
});

const send = command({
	name: 'send',
	description: 'Sends a message that asks nothing, from Markdown, with its files as replies. Prints its Sent, which edit takes.',
	tool: 'send_message',
	params: [
		FILES,
		LABELS,
		VIEW,
		{ name: 'link', type: 'string', description: 'An https address: the message gets a button that opens it.', cli: { label: 'url' } },
		{ name: 'linkText', type: 'string', description: 'The link button text, Open by default.', cli: { label: 'text' } },
		CHAT,
		HOME,
		TOPIC,
		REPLY_TO,
		{ name: 'silent', type: 'boolean', description: 'Sends without a notification sound.' },
		STRICT,
		DRY_RUN,
		BODY,
	],
	async run(input, context) {
		if (input.linkText !== undefined && input.link === undefined) return failed({ error: 'usage', message: '--link-text needs --link' });
		const attach = attachOf(input.files, context);
		const session = await openSession(context, { chat: recipient(input, context, replyIn(input)), ...labelsOf(input.labels, attach.attach) });
		const spec = message({ markdown: input.body }, { ...attach, ...viewHost(session, input.view), ...(input.link !== undefined ? { link: { text: input.linkText ?? 'Open', url: input.link } } : {}), ...(input.silent ? { silent: true } : {}) });
		const outcome = await session.chat.send(spec, { ...placeOf(input), ...(input.strict ? { strict: true } : {}), ...(input.dryRun ? { dryRun: true } : {}) });
		if (outcome.kind === 'ok' || outcome.kind === 'dry') report(context, outcome.warnings);
		return fromOutcome(outcome, (result) => (result.kind === 'dry' ? dry(result, session) : { ...result.sent }));
	},
});

const edit = command({
	name: 'edit',
	description: 'Gives a sent message a new body: by the Sent that send printed, or by the ref of a question.',
	tool: 'edit_message',
	params: [
		{ name: 'sent', type: 'json', description: 'The Sent of the message, as send printed it.', cli: { positional: true, label: 'sent json' } },
		{ name: 'ref', type: 'string', description: 'The ref of a question, in place of a Sent.' },
		BODY,
	],
	async run(input, context) {
		if ((input.sent === undefined) === (input.ref === undefined)) return failed({ error: 'usage', message: 'edit takes a Sent or --ref, exactly one of them' });
		if (input.ref !== undefined && isHookRef(input.ref)) return hookRefused(input.ref);
		const session = await openSession(context, { chat: chatOfMessage(input.ref !== undefined ? { ref: input.ref } : { sent: isSent(input.sent) ? input.sent : undefined }) });
		let sent = input.sent;
		if (input.ref !== undefined) {
			const question = await session.chat.get(input.ref);
			if (!question) return failed({ error: 'refused', code: 'unknown-ref', message: `no question ${input.ref} is stored` });
			if (!('sent' in question && question.sent)) return failed({ error: 'refused', code: 'unconfirmed-message', message: `no message of question ${input.ref} is known yet` });
			sent = question.sent;
		}
		if (!isSent(sent)) return failed({ error: 'refused', code: 'shape', message: 'the Sent breaks its type: pass the JSON that send printed' });
		if (sent.ref !== undefined && isHookRef(sent.ref)) return hookRefused(sent.ref);
		if (await isHookMessage(session.store, sent)) return failed({ error: 'refused', code: 'shape', message: `message ${sent.message} belongs to a permission hook, which alone changes it` });
		const outcome = await session.chat.edit(sent, { markdown: input.body });
		return fromOutcome(outcome, ({ kind: _kind, ...result }) => result);
	},
});

const ask = command({
	name: 'ask',
	description: 'Asks a question with options, yes or no, or a text answer, with its files as replies. Prints its ref, its status and next: push when the answer command receives it, else wait.',
	tool: 'ask_question',
	params: [
		{ name: 'answer', type: ['choice', 'yesNo', 'text'], description: 'How the question is answered: a tap on an option, a tap on yes or no, or a reply.', cli: { switches: { 'yes-no': 'yesNo', text: 'text' } } },
		{
			name: 'options',
			type: 'json',
			many: true,
			description: 'The 2 to 8 options: each a label of 1 to 46 characters, or { label, tab } to bind the option to the tab of that label, as a pick in the view needs when the two differ. On the CLI each -o is a label.',
			schema: { anyOf: [{ type: 'string' }, { type: 'object', properties: { label: { type: 'string' }, tab: { type: 'string' } }, required: ['label'], additionalProperties: false }] },
			cli: { short: 'o', flag: 'option', label: 'option', text: true },
		},
		{
			name: 'recommend',
			type: 'string',
			description: 'The label of the option you recommend. Its button is blue, and a question to several people marks it with a star. A view whose tab is recommended sets it by itself.',
			cli: { label: 'option' },
		},
		{ name: 'once', type: 'boolean', description: 'Forbids a correction after the first answer.' },
		{
			name: 'decider',
			type: 'integer',
			description: 'The user id of the one person whose choice answers the question, one of users in info. A choice of anybody else is a vote and answers nothing. Without a decider each choice answers.',
			cli: { label: 'user id' },
		},
		FILES,
		LABELS,
		VIEW,
		ANSWER_IN,
		CHAT,
		HOME,
		TOPIC,
		REPLY_TO,
		{ name: 'meta', type: 'json', description: 'JSON that comes back with the answer, such as the session that asked.' },
		{ name: 'ref', type: 'string', description: 'The question id: 1 to 32 characters of [A-Za-z0-9_-]. Asking again with it sends nothing.' },
		{ name: 'versionOf', type: 'string', description: 'The ref of an open question that this one replaces, in this chat or another. Its message then says so, keeps its text folded and takes no answer.', cli: { label: 'ref' } },
		STRICT,
		DRY_RUN,
		BODY,
	],
	async run(input, context) {
		const kind = input.answer ?? (input.options ? 'choice' : undefined);
		if (kind === undefined) return failed({ error: 'usage', message: 'ask needs -o <option> for each option, --yes-no or --text' });
		if (kind === 'text' && input.decider !== undefined) return failed({ error: 'usage', message: 'a decider belongs to a question with options, and this one takes a text answer' });
		if (kind !== 'choice' && input.options) return failed({ error: 'usage', message: `options belong to a choice, and this question is ${kind}` });
		const given = input.options ?? [];
		if (!given.every(isOptionInput)) return failed({ error: 'usage', message: 'each option is a label, or { label, tab }' });
		const inView = input.answerIn === 'view';
		if (inView && kind === 'text') return failed({ error: 'refused', code: 'shape', message: 'a text question is answered by a reply in the chat, never in a view' });
		if (inView && input.view === undefined) return failed({ error: 'refused', code: 'shape', message: '--answer-in view needs --view with the view whose tabs the options name' });
		if (input.ref !== undefined && isHookRef(input.ref)) return hookRefused(input.ref);
		const attach = attachOf(input.files, context);
		const session = await openSession(context, { chat: recipient(input, context, replyIn(input)), ...labelsOf(input.labels, attach.attach) });
		const body = { markdown: input.body };
		const extras = { ...attach, ...viewHost(session, input.view), ...(input.once ? { once: true } : {}) };
		const held = input.ref !== undefined ? await session.chat.get(input.ref) : undefined;
		if (!held && !input.dryRun) await requireHeard(session);
		const labels = kind === 'yesNo' ? mergeLabels(session.config.labels) : undefined;
		const entries: Option[] = labels
			? [
					{ label: labels.yes, value: 'yes' },
					{ label: labels.no, value: 'no' },
				]
			: given.filter(isOptionInput).map((item) => (isString(item) ? { label: item } : { label: item.label, ...(item.tab !== undefined ? { tab: item.tab } : {}) }));
		if (input.recommend !== undefined && !entries.some((entry) => entry.label === input.recommend)) return failed({ error: 'usage', message: `--recommend names one of the options, and "${input.recommend}" is none` });
		const shown = !held && kind === 'choice' && input.view !== undefined && !input.dryRun ? await tabsOf(viewsOf(session), input.view) : undefined;
		const tabs = held ? boundTabs(held) : inView ? entries.map((entry) => entry.label) : (shown?.tabs ?? []);
		const options = entries.map((entry) => ({ ...entry, ...(entry.tab === undefined && tabs.includes(entry.label) ? { tab: entry.label } : {}), ...(entry.label === input.recommend ? { recommended: true as const } : {}) }));
		const unmatched = shown ? optionsWarning(shown, options) : [];
		if (input.strict && unmatched[0]) return failed({ error: 'refused', code: 'shape', message: `strict: ${unmatched[0].message}` });
		const spec =
			kind === 'text'
				? text(body, extras)
				: choice(body, options, { ...extras, ...(labels ? { layout: 'row' as const } : {}), ...(inView ? { in: 'view' as const } : {}), ...(input.decider !== undefined ? { decider: input.decider } : {}) });
		const outcome = await session.chat.send(spec, {
			needsListener: true,
			...placeOf(input),
			...(input.ref !== undefined ? { ref: input.ref } : {}),
			...(input.meta !== undefined ? { meta: input.meta } : {}),
			...(input.versionOf !== undefined ? { versionOf: input.versionOf } : {}),
			...(input.strict ? { strict: true } : {}),
			...(input.dryRun ? { dryRun: true } : {}),
		});
		if ('warnings' in outcome) report(context, [...unmatched, ...outcome.warnings]);
		const next = outcome.kind === 'ok' ? await nextOf(session, outcome.ref) : 'wait';
		return fromOutcome(outcome, (result) => (result.kind === 'dry' ? dry(result, session) : { ref: result.ref ?? null, status: result.status ?? 'pending', next }));
	},
});

const wait = command({
	name: 'wait',
	description: 'Waits for the answer of a question: 10 s by default, at most 50. Prints pending at the deadline, and whether a listener is alive. votes lists the last choice of everybody else, each with by.id.',
	tool: 'get_answer',
	params: [
		{ name: 'ref', type: 'string', required: true, description: 'The ref that ask printed.', cli: { positional: true } },
		{ name: 'seconds', type: 'integer', description: 'How long to wait: 10 by default, at most 50.', cli: { label: 'n' } },
	],
	async run(input, context) {
		if (!REF.test(input.ref)) return failed({ error: 'usage', message: `the ref "${input.ref}" is not 1 to 32 characters of [A-Za-z0-9_-]` });
		if (isHookRef(input.ref)) return hookRefused(input.ref);
		const session = await openSession(context);
		await session.fake?.answer(input.ref);
		const waited = await session.chat.wait(input.ref, input.seconds !== undefined ? { seconds: input.seconds } : {});
		return done({ ...waited });
	},
});

const close = command({
	name: 'close',
	description: 'Ends a question. With a body the message shows it, with the question folded below. If the answer arrives again with previous, act on it and close again.',
	tool: 'close_question',
	params: [
		{ name: 'ref', type: 'string', required: true, description: 'The ref of the question.', cli: { positional: true } },
		{ ...BODY, required: false, description: 'The resolved form of the question, in Markdown.' },
		{ name: 'answer', type: 'string', description: `Button label for an answer given as text or as a reaction, at most ${LIMITS.label} characters.`, cli: { label: 'label' } },
	],
	async run(input, context) {
		if (isHookRef(input.ref)) return hookRefused(input.ref);
		const session = await openSession(context, { chat: chatOfQuestion(input.ref) });
		const outcome = await session.chat.close(input.ref, input.body !== undefined ? { markdown: input.body } : undefined, input.answer !== undefined ? { answer: input.answer } : {});
		return fromOutcome(outcome, ({ kind: _kind, ...result }) => result);
	},
});

const deleteCommand = command({
	name: 'delete',
	description:
		'Deletes messages that this bot sent, by their ids. It cannot be undone, and Telegram allows it for 48 hours after the send. If one of them is from somebody else or is a question that is not closed, it deletes none. Prints { deleted, missing }: missing lists the ids of messages that are gone already or that the bot cannot see.',
	tool: 'delete_messages',
	params: [
		CHAT,
		HOME,
		{ name: 'dryRun', type: 'boolean', description: 'Checks who sent each message, not its age.' },
		{
			name: 'messages',
			type: 'integer',
			many: true,
			required: true,
			description: 'The ids of the messages, as send printed them: message for the text, and files for its files, each a message of its own. close prints them for a question under sent.',
			cli: { positional: true, label: 'message id' },
		},
	],
	async run(input, context) {
		const { chat } = await openSession(context, { chat: recipient(input, context, 'the message') });
		const outcome = await chat.delete(input.messages, input.dryRun ? { dryRun: true } : {});
		if (outcome.kind === 'refused' || outcome.kind === 'uncertain') return fromOutcome(outcome, () => ({}));
		const { kind, ...result } = outcome;
		if (outcome.kind !== 'partial') return done(kind === 'dry' ? { dryRun: true, ...result } : result);
		const message = outcome.failed.map((left) => `message ${left.message} was not deleted: ${left.reason}`).join(', ');
		if (outcome.failed.every((left) => left.class === 'refused')) return failed({ error: 'refused', code: 'server', message, ...result });
		return failed({ error: 'uncertain', message: `${message}. Run delete again with the same ids: it skips what is gone`, ...result });
	},
});

const pick = command({
	name: 'pick',
	description:
		'Enters a choice for a person who agreed in the chat, as if that person had picked it, or takes an entered choice out again with --clear. Every output marks an entered choice with entered: true. Prints the state of the question.',
	params: [
		{ name: 'ref', type: 'string', required: true, description: 'The ref of the question.', cli: { positional: true } },
		{ name: 'option', type: 'string', description: 'The label of the option, exactly as ask got it.', cli: { short: 'o', label: 'label' } },
		{ name: 'user', type: 'integer', description: 'The id of the person, one of the users who may answer the question. A question with one such user needs none.', cli: { label: 'user id' } },
		{ name: 'comment', type: 'string', description: `The change the person wants to the option: 1 to ${LIMITS.comment} characters. Leave out a remark that asks for no change.`, cli: { label: 'text' } },
		{ name: 'clear', type: 'boolean', description: 'Takes the entered choice of the person out. A choice the person made stays.' },
	],
	async run(input, context) {
		const { ref, option: label, comment } = input;
		if ((label === undefined) !== (input.clear === true)) return failed({ error: 'usage', message: 'pick takes -o <label> or --clear, exactly one of them' });
		if (input.clear && comment !== undefined) return failed({ error: 'usage', message: 'a comment belongs to -o <label>, and --clear takes none' });
		if (isHookRef(ref)) return hookRefused(ref);
		const { chat } = await openSession(context, { chat: chatOfQuestion(ref) });
		const person = input.user !== undefined ? { user: input.user } : {};
		const outcome = label === undefined ? await chat.unpick(ref, person) : await chat.pick(ref, { label, ...person, ...(comment !== undefined ? { comment } : {}) });
		return fromOutcome(outcome, ({ kind: _kind, ...result }) => result);
	},
});

const listenCommand = command({
	name: 'listen',
	description: 'The one process that polls getUpdates: it takes taps and replies, repairs messages and hands every answer to the answer command.',
	params: [
		{ name: 'onAnswer', type: 'string', description: 'A shell command that gets each answer as JSON on stdin and exits 0 within 30 s.', cli: { label: 'cmd' } },
		{ name: 'metaKey', type: 'string', many: true, description: 'A key of meta the answer command needs to route an answer. ask prints next: push only for a meta with all of them.', cli: { label: 'key' } },
		{ name: 'onViewChoice', type: 'string', description: 'A shell command that gets each Desk view choice as JSON on stdin and exits 0 once it stored it.', cli: { label: 'cmd' } },
		{ name: 'onMessage', type: 'string', description: 'A shell command that gets each message that answers nothing, and each reaction, as JSON on stdin and exits 0 within 30 s.', cli: { label: 'cmd' } },
		{
			name: 'onUpdate',
			type: 'string',
			description: 'A shell command that gets each update of your chats as JSON on stdin, { key, epoch, updateId, update, handled }, and exits 0 once it stored it: within 10 s for a tap, 30 s for anything else.',
			cli: { label: 'cmd' },
		},
	],
	async run(input, context) {
		const { onAnswer, onMessage, onUpdate, onViewChoice } = input;
		if (input.metaKey && onAnswer === undefined) return failed({ error: 'usage', message: '--meta-key belongs to --on-answer' });
		if (context.env.TELEGRAM_AGENT_UI_FAKE) return failed({ error: 'usage', message: 'fake mode has a built-in listener' });
		const session = await openSession(context, { ...(onAnswer !== undefined ? { onAnswer: (answer) => runShell(onAnswer, answer) } : {}), replies: onMessage !== undefined || onUpdate !== undefined });
		const { chat, call, store, config } = session;
		context.log(`listening for @${config.bot.username}`);
		const stopped = await listen({
			chat,
			target: config.chat,
			...(config.chats ? { chats: config.chats } : {}),
			origin: session.origin,
			allow: config.users,
			call,
			store,
			signal: context.signal,
			labels: config.labels,
			log: context.log,
			...(onAnswer !== undefined ? { push: { metaKeys: input.metaKey ?? [] } } : {}),
			...(session.views ? { views: session.views } : {}),
			...(onMessage !== undefined ? { onMessage: (inbound: unknown) => runShell(onMessage, inbound) } : {}),
			...(onViewChoice !== undefined ? { onViewChoice: (picked) => runShell(onViewChoice, picked) } : {}),
			...(onUpdate !== undefined ? { onUpdate: (update: unknown, deadline: number) => runShell(onUpdate, update, deadline) } : {}),
		});
		if (stopped.reason === 'signal') return done({ stopped: 'signal' });
		return failed({ error: 'stopped', code: stopped.reason, message: stopped.message });
	},
});

const NO_DOWNLOAD: FileSource = {
	download: () => Promise.reject(new Error('fake mode downloads no file')),
};

const fetchCommand = command({
	name: 'fetch',
	description:
		'Downloads a file the user sent in a configured chat into a cache on this machine, by the file id that a message or update command received. Prints { id, path, bytes, cached }. A file id that no message of an allowed user carried is refused.',
	tool: 'fetch_file',
	params: [{ name: 'id', type: 'string', required: true, description: "Telegram's file id of the file, as a message or update command received it.", cli: { positional: true, label: 'file id' } }],
	async run(input, context) {
		const session = await openSession(context);
		const { config, store, call } = session;
		const localFiles = context.env.TELEGRAM_AGENT_UI_FAKE ? undefined : await localFilesOf(context.env, config);
		const from: FileSource = localFiles !== undefined ? { localFiles } : session.download ? { download: session.download } : NO_DOWNLOAD;
		const fetched = await fetchFile({ id: input.id, store, call, cache: join(session.where.store, 'media'), chat: config.chat, ...(config.chats ? { chats: config.chats } : {}), allow: config.users, from, scrub: session.scrub });
		if (fetched.kind === 'ok') return done({ id: fetched.id, path: fetched.path, bytes: fetched.bytes, cached: fetched.cached });
		if (fetched.code === 'token') return failed({ error: 'no-config', message: `${fetched.reason}. Run init with a new token` });
		return failed({ error: 'refused', code: fetched.code, message: fetched.reason });
	},
});

function telegramFailure(result: Exclude<ReactResult, { kind: 'ok' }> | TopicRefused | TopicUncertain, uncertain: string): Result {
	if (result.kind === 'uncertain') return failed({ error: 'uncertain', message: `${result.reason}: ${uncertain}` });
	if (result.code === 'token') return failed({ error: 'no-config', message: `${result.reason}. Run init with a new token` });
	return failed({ error: 'refused', code: result.code, message: result.reason });
}

const reactCommand = command({
	name: 'react',
	description: 'Puts one emoji on a message of the chat, such as 👀 for seen or 👍 for done, in place of the one it had. Without an emoji it takes that one off.',
	params: [
		CHAT,
		HOME,
		{ name: 'message', type: 'integer', required: true, description: 'The id of the message, as send or a message command printed it.', cli: { positional: true, label: 'message id' } },
		{ name: 'emoji', type: 'string', description: 'One emoji that Telegram allows as a reaction.', cli: { positional: true } },
	],
	async run(input, context) {
		const session = await openSession(context, { chat: recipient(input, context, `message ${input.message}`) });
		const set = await react(session.call, session.chatId, input.message, input.emoji);
		return set.kind === 'ok' ? done({ message: input.message, emoji: input.emoji ?? null }) : telegramFailure(set, 'run react again, which changes nothing if the reaction is set');
	},
});

const pinCommand = command({
	name: 'pin',
	description: 'Pins a message. In a group the bot needs the admin right to pin.',
	params: [
		CHAT,
		HOME,
		{ name: 'message', type: 'integer', required: true, description: 'The message id.', cli: { positional: true, label: 'message id' } },
		{ name: 'off', type: 'boolean', description: 'Unpins it.' },
	],
	async run(input, context) {
		const session = await openSession(context, { chat: recipient(input, context, `message ${input.message}`) });
		const set = await pin(session.call, session.chatId, input.message, !input.off);
		return set.kind === 'ok' ? done({ message: input.message, pinned: !input.off }) : telegramFailure(set, 'run pin again');
	},
});

function refuseTaken(config: Config, name: string, id: number): void {
	const known = Object.entries(config.chats ?? {});
	if (known.some(([taken]) => taken === name)) throw new Failed({ error: 'refused', code: 'conflict', message: `the name ${name} is taken` });
	const holder = id === config.chat ? 'chat' : known.find(([, taken]) => taken === id)?.[0];
	if (holder !== undefined) throw new Failed({ error: 'refused', code: 'conflict', message: `the config has chat ${id} as ${holder}` });
}

const chatAdd = command({
	name: 'chat add',
	description: 'Adds a chat for listen and fetch. The bot must be an admin there. With --here, what an agent sends from the git repository of this directory goes there.',
	params: [
		{ name: 'name', type: 'string', required: true, description: 'The name its messages carry.', cli: { positional: true } },
		{ name: 'id', type: 'integer', required: true, description: 'The chat id.', cli: { positional: true, label: 'chat id' } },
		{ name: 'here', type: 'boolean', description: 'Makes the chat the group of the project of this directory. For a name and id that belong together already, it does only that.' },
	],
	async run({ name, id, here }, context) {
		if (!isChatName(name)) return failed({ error: 'usage', message: 'a name is 1 to 32 characters of a-z, 0-9 and -, with a letter first' });
		if (context.env.TELEGRAM_AGENT_UI_FAKE) return failed({ error: 'usage', message: 'unset TELEGRAM_AGENT_UI_FAKE to add a chat' });
		const { call, config } = await openSession(context);
		const directory = context.cwd ?? '/';
		const project = here ? await projectOf(directory) : undefined;
		if (here && project === undefined) return failed({ error: 'usage', message: `--here binds a git repository, and ${directory} is in none` });
		const known = here === true && own(config.chats, name) === id;
		if (!known) refuseTaken(config, name, id);
		const found = await isAdmin(call, id, config.bot.id);
		if (found.kind !== 'ok') return telegramFailure(found, 'run chat add again');
		if (!found.admin) return failed({ error: 'refused', code: 'chat', message: `a person must make @${config.bot.username} an admin of chat ${id}` });
		const { chats } = await changeConfig(context.env, readConfig, (now) => {
			if (!known || own(now.chats, name) !== id) refuseTaken(now, name, id);
			return { ...now, chats: { ...now.chats, [name]: id }, ...(project !== undefined ? { projects: { ...now.projects, [project]: name } } : {}) };
		});
		return done({ chats, ...(project !== undefined ? { project } : {}), ...(known ? {} : { next: 'Restart telegram-agent-ui listen' }) });
	},
});

const chatPhoto = command({
	name: 'chat photo',
	description: 'Sets the photo of a group from chats in the config. The bot must be an admin there.',
	params: [
		{ name: 'name', type: 'string', required: true, description: 'The name of the group in chats.', cli: { positional: true } },
		{ name: 'image', type: 'string', required: true, description: 'A square png or jpg below the roots. Telegram shows it as a circle.', cli: { positional: true, label: 'file' } },
	],
	async run({ name, image }, context) {
		const { call, config, roots } = await openSession(context);
		const chat = new Map(Object.entries(config.chats ?? {})).get(name);
		if (chat === undefined) return failed({ error: 'refused', code: 'chat', message: `the config has no chat ${name}: chat add adds one` });
		const read = await openPublishable([image], { roots, cwd: context.cwd ?? '/', home: context.env.HOME || homedir() });
		if (read.kind === 'refused') return failed({ error: 'refused', code: read.code, message: read.reason });
		const [photo] = read.files;
		if (!photo) return failed({ error: 'refused', code: 'shape', message: `cannot open ${image}` });
		try {
			const set = await setChatPhoto(call, chat, photo);
			return set.kind === 'ok' ? done({ chat: name, photo: photo.path }) : telegramFailure(set, 'the photo may be set: look at the group before you run chat photo again');
		} finally {
			await photo.close();
		}
	},
});

const chatDescription = command({
	name: 'chat description',
	description: 'Sets the description of a group. The bot must be an admin there that may change the group info.',
	params: [
		{ name: 'name', type: 'string', required: true, description: 'The name of the group in chats.', cli: { positional: true } },
		{ name: 'text', type: 'string', required: true, description: `Plain text of at most ${CHAT_DESCRIPTION.most} characters. Empty removes the description.`, cli: { positional: true } },
	],
	async run({ name, text }, context) {
		if (text.length > CHAT_DESCRIPTION.most) return failed({ error: 'refused', code: 'shape', message: `a description has at most ${CHAT_DESCRIPTION.most} characters, not ${text.length}` });
		const { call, config } = await openSession(context);
		const chat = own(config.chats, name);
		if (chat === undefined) return failed({ error: 'refused', code: 'chat', message: `the config has no chat ${name}: chat add adds one` });
		const set = await setChatDescription(call, chat, text);
		return set.kind === 'ok' ? done({ chat: name, description: text }) : telegramFailure(set, 'run chat description again');
	},
});

const topicCreate = command({
	name: 'topic create',
	description: 'Makes a topic in the private chat and prints its id, which send and ask take as --topic. Needs topic mode.',
	params: [{ name: 'name', type: 'string', required: true, description: 'The name of the topic: 1 to 128 characters.', cli: { positional: true } }],
	async run(input, context) {
		const session = await openSession(context);
		const made = await createTopic(session.call, session.config.chat, input.name);
		if (made.kind === 'ok') return done({ topic: made.topic, name: made.name });
		return telegramFailure(made, 'the topic may exist; it is not made again, since a second call could make a second one');
	},
});

const topicIconsCommand = command({
	name: 'topic icons',
	description: 'Lists the icons a topic may have, each { id, emoji }, which topic icon takes. Needs topic mode.',
	params: [],
	async run(_input, context) {
		const session = await openSession(context);
		const listed = await topicIcons(session.call);
		return listed.kind === 'ok' ? done({ icons: listed.icons }) : telegramFailure(listed, 'run topic icons again');
	},
});

const topicIcon = command({
	name: 'topic icon',
	description: 'Sets the icon of a topic, one of topic icons. Needs topic mode. A client may draw the new icon later.',
	params: [
		{ name: 'id', type: 'integer', required: true, description: 'The id of the topic, as topic create printed it.', cli: { positional: true } },
		{ name: 'icon', type: 'string', required: true, description: 'The custom emoji id of the icon, as topic icons lists it.', cli: { positional: true, label: 'custom emoji id' } },
	],
	async run(input, context) {
		const session = await openSession(context);
		const set = await setTopicIcon(session.call, session.config.chat, input.id, input.icon);
		return set.kind === 'ok' ? done({ topic: input.id, icon: input.icon, changed: set.changed }) : telegramFailure(set, 'the icon may be set: run topic icon again, which changes nothing then');
	},
});

async function warnReplaced(views: ViewClient, id: string, labels: readonly string[], context: Context): Promise<void> {
	const earlier = await views.has(id).catch(() => undefined);
	if (!earlier) return context.log(`warning replace: the view host gave no answer about the view ${id}, so its tab labels went unchecked`);
	if (earlier.kind === 'missing') return context.log(`warning replace: no view ${id} is on the view host, so this one is new`);
	if (earlier.kind === 'refused') return context.log(`warning replace: the view host refused to read the view ${id}: ${earlier.reason}`);
	for (const label of earlier.tabs.filter((tab) => !labels.includes(tab))) {
		context.log(`warning missing-tab: the view ${id} had the tab "${label}", and this one has none of that label: a button that names it opens the first tab`);
	}
}

async function photographed(prepared: PreparedView, context: Context): Promise<{ kind: 'unfit'; reason: string } | { kind: 'ok'; shown: { shots?: string[] } }> {
	if (context.env.CHROME_PATH === '') return { kind: 'ok', shown: {} };
	const browser = findBrowser(context.env);
	const taken = browser === undefined ? { kind: 'failed' as const, reason: 'no Chrome, Chromium or Edge was found, and CHROME_PATH names none' } : await shotsOf(prepared, browser);
	if (taken.kind === 'unfit') return taken;
	if (taken.kind === 'failed') context.log(`warning unseen: ${taken.reason}. Open each page at 1280 px and 390 px before you send the view`);
	for (const { label, content } of prepared.view.tabs) {
		if ('page' in content && content.script) context.log(`warning unseen: tab "${label}" runs scripts, which view put does not run on this machine. Open it in the view, in the light and in the dark theme, before you send it`);
	}
	if (taken.kind === 'ok' && taken.shots.length > 0) context.log('look: open each picture of shots before you send the view. It shows a page tab at 1280 px, at 390 px and at 390 px in the dark theme');
	return { kind: 'ok', shown: taken.kind === 'ok' && taken.shots.length > 0 ? { shots: taken.shots } : {} };
}

const viewPut = command({
	name: 'view put',
	description:
		'Publishes a view: uploads each file below the roots as a tab, with the images it names, and images and mp4 videos as a gallery tab, to the view host in your Cloudflare account. Prints its id, its url, its files, its expiry and shots, a picture of each page tab at 1280 px, 390 px and 390 px in the dark theme: open them before you send the view. send and ask open it with --view <id>.',
	tool: 'publish_view',
	params: [
		{ name: 'title', type: 'string', description: 'The title above the tabs.', cli: { label: 'text' } },
		TABS,
		TAB_JSON,
		{ name: 'ttl', type: 'integer', description: `The days the view lives: 7 by default, at most ${VIEW_TTL.most}.`, cli: { label: 'days' } },
		{ name: 'replace', type: 'string', description: 'The id of a view to replace. It keeps its id, so a button sent before opens the new view.', cli: { label: 'id' } },
		{ name: 'raw', type: 'boolean', description: "Shows each page tab as its file has it, without the theme's colours, font and body margin." },
		{ name: 'script', type: 'boolean', description: 'Runs every script of each page tab: <script> elements, on... handlers, javascript: addresses and scripts from https hosts. The page loads from and sends to any https host, so use it only for code you wrote. It cannot reach the launch data, and localStorage and sessionStorage start empty at each load.' },
		DRY_RUN,
	],
	async run(input, context) {
		const odd = input.tabs.find((tab) => !isTab(tab));
		if (odd !== undefined) return failed({ error: 'usage', message: `each tab is { label, file, caption?, role?, recommended? } with a role of option or comparison and a recommended of true or false, and this one is ${JSON.stringify(odd)}` });
		const read = tabInputs(input.tabs.filter(isTab), context);
		if (!read.ok) return failed(read.failure);
		if (input.ttl !== undefined && (input.ttl < 1 || input.ttl > VIEW_TTL.most)) return failed({ error: 'usage', message: `--ttl takes 1 to ${VIEW_TTL.most} days` });
		if (input.replace !== undefined && !VIEW_ID.test(input.replace)) return failed({ error: 'usage', message: `the view id "${input.replace}" is not 22 base64url characters` });
		const session = await openSession(context);
		if (input.replace !== undefined) {
			const labels = new Set(read.tabs.map((tab) => tab.label));
			const bound = await openBindings(session.store, input.replace);
			const dropped = bound.flatMap(({ ref, tabs }) => tabs.filter((tab) => !labels.has(tab)).map((tab) => `"${tab}" of question ${ref}`));
			if (dropped.length > 0) {
				return failed({ error: 'refused', code: 'shape', message: `the view ${input.replace} keeps every tab that an open question answered in it binds, and this one lacks ${dropped.join(', ')}: keep those tabs, or close the questions first` });
			}
			const options = optionTabs(read.tabs);
			const moved = options ? bound.filter(({ tabs }) => !sameTabs(tabs, options)).map(({ ref }) => ref) : [];
			if (moved.length > 0) {
				return failed({ error: 'refused', code: 'shape', message: `the open questions ${moved.join(', ')} are answered in the view ${input.replace} with other options or another order: keep the options, or close the questions first` });
			}
			const expiresAt = Date.now() + (input.ttl ?? VIEW_TTL.default) * DAY;
			const outlived = bound.filter((question) => question.expiresAt === undefined || question.expiresAt > expiresAt).map((question) => question.ref);
			if (outlived.length > 0) {
				return failed({ error: 'refused', code: 'shape', message: `the view ${input.replace} would expire before the open questions ${outlived.join(', ')} answered in it: give it a longer --ttl, or close those questions first` });
			}
		}
		const views = input.dryRun ? undefined : viewsOf(session);
		const ready = await prepareView({ ...(input.title !== undefined ? { title: input.title } : {}), tabs: read.tabs }, { roots: session.roots, ...(input.raw ? { raw: true } : {}), ...(input.script ? { script: true } : {}) });
		if (ready.kind === 'refused') return failed({ error: 'refused', code: ready.code, message: ready.reason });
		const seen = await photographed(ready.prepared, context);
		if (seen.kind === 'unfit') return failed({ error: 'refused', code: 'shape', message: seen.reason });
		const labels = read.tabs.map((tab) => tab.label);
		if (!views) return done({ dryRun: true, roots: session.roots, tabs: labels, files: ready.files, media: ready.prepared.media.length, ...seen.shown });
		if (input.replace !== undefined) await warnReplaced(views, input.replace, labels, context);
		const put = await views.put(ready.prepared, { ...(input.replace !== undefined ? { id: input.replace } : {}), ...(input.ttl !== undefined ? { ttlDays: input.ttl } : {}) });
		if (put.kind === 'ok') return done({ id: put.id, url: put.url, expiresAt: put.expiresAt, files: ready.files, ...seen.shown });
		if (put.kind === 'uncertain') return failed({ error: 'uncertain', message: `${put.reason}. The view may be stored: run view put --replace ${put.id} with the same tabs`, id: put.id });
		if (put.status === 409) return failed({ error: 'no-view-host', message: `${put.reason}. The view host is of another release: a person runs telegram-agent-ui view deploy` });
		return failed({ error: 'refused', code: 'view-host', message: put.reason });
	},
});

const VIEW_ID_PARAM = { name: 'id', type: 'string', required: true, description: 'The id that view put printed.', cli: { positional: true } } as const;

const viewDelete = command({
	name: 'view delete',
	description: 'Deletes a view and its media from the view host. A button that opens it shows that the view is gone.',
	params: [VIEW_ID_PARAM],
	async run(input, context) {
		if (!VIEW_ID.test(input.id)) return failed({ error: 'usage', message: `the view id "${input.id}" is not 22 base64url characters` });
		const session = await openSession(context);
		const deleted = await viewsOf(session).delete(input.id);
		if (deleted.kind === 'ok') return done({ id: input.id, deleted: true });
		if (deleted.kind === 'missing') return failed({ error: 'refused', code: 'unknown-view', message: `no view ${input.id} is on the view host` });
		return failed({ error: 'refused', code: 'view-host', message: deleted.reason });
	},
});

const viewContext = command({
	name: 'view context',
	description: 'Shows a question in Markdown above the tabs of a view, for the ref that its message opens the view with. Writing it again replaces it.',
	params: [VIEW_ID_PARAM, { name: 'ref', type: 'string', required: true, description: 'The ref of the question: 1 to 32 characters of [A-Za-z0-9_-].' }, { ...BODY, description: 'The question in Markdown.' }, { name: 'deskChoices', type: 'json', description: 'The Desk answer options, as JSON objects with index, label and tab.' }, { name: 'picks', type: 'json', description: 'The picks on --desk-choices so far, as JSON objects with label, optional comment, and user, the id of the person who picked: only that person sees the pick, as their own vote. by, a name, shows it to the others too.' }],
	async run(input, context) {
		if (!VIEW_ID.test(input.id)) return failed({ error: 'usage', message: `the view id "${input.id}" is not 22 base64url characters` });
		if (!REF.test(input.ref)) return failed({ error: 'usage', message: `the ref "${input.ref}" is not 1 to 32 characters of [A-Za-z0-9_-]` });
		const session = await openSession(context);
		const views = viewsOf(session);
		const binding = input.deskChoices === undefined ? undefined : { options: input.deskChoices, once: false, desk: true };
		if (binding && !isBinding(binding, contextTabs(binding))) return failed({ error: 'usage', message: '--desk-choices needs valid options with index, label and tab' });
		const picks = input.picks ?? [];
		if (!isPicks(picks) || !picks.every(({ label }) => binding?.options.some((option) => option.label === label))) return failed({ error: 'usage', message: '--picks needs objects with user or by, a label of --desk-choices, and an optional comment' });
		const written = await session.store.lock(questionKey(input.ref), async () => {
			const question = parseQuestion(await session.store.get(questionKey(input.ref)));
			if (question && question.status !== 'closed' && question.spec.view === input.id && bindingOf(question)) return 'bound' as const;
			try {
				return await views.context(input.id, input.ref, { markdown: input.body }, binding, picks);
			} catch (error) {
				return { kind: 'failed' as const, reason: error instanceof Error ? error.message : String(error) };
			}
		});
		if (written === 'bound') {
			return failed({ error: 'refused', code: 'shape', message: `the open question ${input.ref} is answered in the view ${input.id}, and its stored question holds its options: close it first, or use another ref` });
		}
		if (written.kind === 'failed') return failed({ error: 'uncertain', message: `${written.reason}. The question may be stored: run view context again with the same file`, id: input.id });
		if (written.kind === 'ok') return done({ id: input.id, ref: input.ref });
		if (written.kind === 'missing') return failed({ error: 'refused', code: 'unknown-view', message: `no view ${input.id} is on the view host` });
		return failed({ error: 'refused', code: 'view-host', message: written.reason });
	},
});

const viewStatus = command({
	name: 'view status',
	description: 'Prints the tab labels, the options with the recommended one, and the expiry of a view on the view host, or missing: true when it has none of that id.',
	params: [VIEW_ID_PARAM],
	async run(input, context) {
		if (!VIEW_ID.test(input.id)) return failed({ error: 'usage', message: `the view id "${input.id}" is not 22 base64url characters` });
		const session = await openSession(context);
		const views = viewsOf(session);
		let found: Awaited<ReturnType<ViewClient['has']>>;
		try {
			found = await views.has(input.id);
		} catch (error) {
			return failed({ error: 'uncertain', message: `${error instanceof Error ? error.message : String(error)}. Nothing changed: run view status again`, id: input.id });
		}
		if (found.kind === 'present') return done({ id: input.id, tabs: found.tabs, ...(found.options ? { options: found.options } : {}), ...(found.recommended !== undefined ? { recommended: found.recommended } : {}), expiresAt: found.expiresAt });
		if (found.kind === 'missing') return done({ id: input.id, missing: true });
		return failed({ error: 'refused', code: 'view-host', message: found.reason });
	},
});

const viewDeployCommand = command({
	name: 'view deploy',
	description: 'Deploys the view host to your Cloudflare account with your wrangler login, and stores its origin in the config.',
	params: [
		{ name: 'theme', type: 'string', description: 'A shadcn cssVars theme as JSON, below the roots. It stays for later deploys.', cli: { label: 'file' } },
		{ name: 'noTheme', type: 'boolean', description: 'Drops the stored theme.' },
		{ name: 'route', type: 'string', description: 'A whole host of your own domain, such as views.example.com/*, in place of workers.dev. It stays for later deploys.', cli: { label: 'pattern' } },
		{ name: 'zone', type: 'string', description: 'The Cloudflare zone of --route, such as example.com, for a host whose zone wrangler cannot infer. It stays for later deploys until --route changes.', cli: { label: 'name' } },
		{ name: 'account', type: 'string', description: 'The Cloudflare account id, for a login with several accounts; CLOUDFLARE_ACCOUNT_ID by default. It stays for later deploys.', cli: { label: 'id' } },
		{ name: 'rotateKeys', type: 'boolean', description: 'Replaces the upload key and the media key: every media URL signed before ends.' },
	],
	run: (input, context) => viewDeploy(input, context),
});

const mcpInitCommand = command({
	name: 'mcp init',
	description: 'Writes the MCP server entry npx telegram-agent-ui@latest mcp into the user config of an MCP client. Installs nothing.',
	params: [{ name: 'client', type: MCP_CLIENTS, required: true, description: 'The MCP client whose config gets the entry.', cli: { label: MCP_CLIENTS.join('|') } }],
	run: (input, context) => mcpInit(input.client, context.env),
});

const HOOK_CLIENT = { name: 'client', type: HOOK_CLIENTS, required: true, description: 'The harness that runs the hook: Claude Code or Codex.', cli: { label: HOOK_CLIENTS.join('|') } } as const;

const hookPermissionRequest = command({
	name: 'hook permission-request',
	description:
		"The PermissionRequest hook of Claude Code and Codex: reads the tool call on stdin, asks on Telegram with Allow and Deny, and prints the decision. Any failure prints a denial. An input too long for a question prints {} for Claude Code, which then asks at its terminal, and a denial for Codex.",
	params: [HOOK_CLIENT, { name: 'seconds', type: 'integer', description: `How long the question takes answers: ${HOOK_SECONDS.most} by default and at most, 30 s inside the hook timeout of ${HOOK_SECONDS.timeout}.`, cli: { label: 'n' } }],
	run: (input, context) => permissionRequest(input, context),
	failClosed: (failure) => denial(failure.message),
});

const hookNotification = command({
	name: 'hook notification',
	description: 'The Notification hook of Claude Code: sends its text to Telegram when an agent waits for input or a permission, and nothing for other notifications.',
	params: [{ name: 'client', type: ['claude'], required: true, description: 'The harness that runs the hook: Codex has no notification hook.', cli: { label: 'claude' } }],
	run: (_input, context) => notification(context),
});

const hookInitCommand = command({
	name: 'hook init',
	description: "Writes the hook entries into the harness's user settings, keeping every other entry. Tool input then leaves the machine for Telegram.",
	params: [HOOK_CLIENT],
	run: (input, context) => hookInit(input.client, context),
});

const SECRET_ID = { name: 'id', type: 'string', required: true, description: 'The id that secret ask printed.', cli: { positional: true } } as const;

const secretAskCommand = command({
	name: 'secret ask',
	description:
		'Asks the user for a password, token or code in a form that opens from the chat, works once and waits 24 h. Prints { status: waiting, id, sent, expiresAt }. A process of its own keeps the values in memory for secret run, and no command prints them. Needs the view host and Node 22 or newer.',
	params: [
		TOPIC,
		REPLY_TO,
		{ name: 'onReceived', type: 'string', description: 'A shell command that gets { sent, fields } as JSON on stdin once the values arrived, without the id and the values, and exits 0 within 30 s.', cli: { label: 'cmd' } },
		{
			name: 'spec',
			type: 'string',
			required: true,
			description: `The form as JSON: { title, reason, asker?, fields: [{ name, label, secret?, optional?, numeric? }], minutes? } with 1 to 4 fields. minutes is how long the values can be used after they arrived: ${MINUTES.default} by default, at most ${MINUTES.most}.`,
			cli: { positional: true, file: true, label: 'spec.json or -' },
		},
	],
	run: (input, context) => secretAsk({ ...placeOf(input), ...(input.onReceived !== undefined ? { onReceived: input.onReceived } : {}), spec: input.spec }, context),
});

const secretWaitCommand = command({
	name: 'secret wait',
	description: 'Waits for the values of a form: 10 s by default, at most 50. Prints received with the names of the filled fields and the time they are forgotten, or waiting at the deadline.',
	params: [SECRET_ID, { name: 'seconds', type: 'integer', description: 'How long to wait: 10 by default, at most 50.', cli: { label: 'n' } }],
	run: (input, context) => secretWait(input.id, input.seconds, context),
});

const secretForgetCommand = command({
	name: 'secret forget',
	description: 'Forgets the values of a form at once. Before they arrived it cancels the form.',
	params: [SECRET_ID],
	run: (input, context) => secretForget(input.id, context),
});

export const commands: readonly Command[] = [
	command({ name: 'init', description: 'Pairs a bot with your private chat and writes the config.', params: [], run: (_input, context) => init(context) }),
	info,
	send,
	edit,
	ask,
	wait,
	close,
	deleteCommand,
	pick,
	viewPut,
	viewDelete,
	viewContext,
	viewStatus,
	viewDeployCommand,
	listenCommand,
	fetchCommand,
	reactCommand,
	pinCommand,
	chatAdd,
	chatPhoto,
	chatDescription,
	topicCreate,
	topicIconsCommand,
	topicIcon,
	secretAskCommand,
	secretWaitCommand,
	secretForgetCommand,
	hookPermissionRequest,
	hookNotification,
	hookInitCommand,
	mcpInitCommand,
];

export function findCommand(args: readonly string[]): { command: Command; rest: string[] } | undefined {
	for (const words of [2, 1]) {
		const name = args.slice(0, words).join(' ');
		const found = commands.find((entry) => entry.name === name);
		if (found && args.length >= words) return { command: found, rest: args.slice(words) };
	}
	return undefined;
}

