import type { InlineKeyboardButton } from '@grammyjs/types';
import { checkLabels } from './labels.ts';
import { isGroup, pickLine, picksOf } from './people.ts';
import { checkSpec, messageBodyIssue, specWarnings } from './shape.ts';
import { type AnswerSpec, type Attachment, type Body, type Call, type ChoiceBinding, defaultLabels, type Labels, type Question, type Sent, ShapeError, type ShownPick, type Spec, type Step, type Warning } from './types.ts';

export const callbackData = (ref: string, index: number) => `q:${ref}:${index}`;

export function viewUrl(view: { id: string; origin: string }, ref?: string, tab?: string): string {
	const url = new URL('/', view.origin);
	url.searchParams.set('v', view.id);
	if (ref !== undefined) url.searchParams.set('q', ref);
	if (tab !== undefined) url.searchParams.set('t', tab);
	return url.href;
}

const TAB_KEY = 7;
export function tabKey(tab: string): string {
	let key = 0;
	for (let index = 0; index < tab.length; index++) key = (Math.imul(key, 31) + tab.charCodeAt(index)) >>> 0;
	return key.toString(36).padStart(TAB_KEY, '0');
}

export function groupViewUrl(botUsername: string | undefined, view: string, ref?: string, tab?: string): string {
	if (!/^\w{1,32}$/.test(botUsername ?? '')) throw new ShapeError('a view opens from a group through the link of its bot, and no botUsername is given');
	const question = ref === undefined ? '' : `${tab === undefined ? '-'.repeat(TAB_KEY) : tabKey(tab)}${ref}`;
	return `https://t.me/${botUsername}?startapp=${view}${question}`;
}

export const inView = (answer: AnswerSpec | undefined) => answer?.type === 'choice' && answer.in === 'view';

export function bindingOf(question: Pick<Question, 'spec' | 'expiresAt' | 'status'>): ChoiceBinding | undefined {
	const { answer } = question.spec;
	if (answer.type !== 'choice' || answer.in !== 'view') return undefined;
	const options = answer.options.flatMap((option, index) => (option.tab !== undefined ? [{ index, label: option.label, tab: option.tab }] : []));
	return {
		options,
		once: answer.once === true,
		...(question.expiresAt !== undefined ? { expiresAt: question.expiresAt } : {}),
		...(question.status === 'closed' ? { closed: true } : {}),
	};
}

function answerRows(ref: string, answer: AnswerSpec, picked: number | undefined, onlyPicked: boolean): InlineKeyboardButton[][] {
	if (answer.type !== 'choice' || answer.in === 'view') return [];
	const buttons = answer.options.flatMap((option, index): InlineKeyboardButton[] => {
		if (onlyPicked && index !== picked) return [];
		const style = picked === undefined ? option.style : index === picked ? 'success' : undefined;
		const text = index === picked ? `✓ ${option.label}` : option.label;
		return [{ text, callback_data: callbackData(ref, index), ...(style ? { style } : {}) }];
	});
	if (buttons.length === 0) return [];
	return answer.layout === 'row' ? [buttons] : buttons.map((button) => [button]);
}

type Place = { chat: number; botUsername?: string | undefined };

function viewRow(place: Place, view: { id: string; origin: string }, labels: Labels, ref?: string, tab?: string, text = labels.view, picked = false): InlineKeyboardButton[] {
	const opens = isGroup(place.chat) ? { url: groupViewUrl(place.botUsername, view.id, ref, tab) } : { web_app: { url: viewUrl(view, ref, tab) } };
	return [{ text, ...opens, ...(picked ? { style: 'success' as const } : {}) }];
}

const markup = (rows: InlineKeyboardButton[][]) => (rows.length > 0 ? { reply_markup: { inline_keyboard: rows } } : {});

type Kind = 'photo' | 'video' | 'document';
const PHOTO = /\.(png|jpe?g|webp)$/i;
const VIDEO = /\.mp4$/i;
export const kindOf = (file: Attachment): Kind => file.as ?? (PHOTO.test(file.path) ? 'photo' : VIDEO.test(file.path) ? 'video' : 'document');

const METHOD = { photo: 'sendPhoto', video: 'sendVideo', document: 'sendDocument' } as const;

function filesCall(group: { file: Attachment; kind: Kind }[], base: Record<string, unknown>): Call {
	const [only] = group;
	if (group.length === 1 && only) {
		const { file, kind } = only;
		return {
			method: METHOD[kind],
			payload: { ...base, ...(file.caption !== undefined ? { caption: file.caption } : {}), ...(kind === 'video' ? { supports_streaming: true } : {}) },
			files: [{ field: kind, path: file.path }],
		};
	}
	const media = group.map(({ file, kind }, index) => ({
		type: kind,
		media: `attach://file${index}`,
		...(file.caption !== undefined ? { caption: file.caption } : {}),
		...(kind === 'video' ? { supports_streaming: true } : {}),
	}));
	return { method: 'sendMediaGroup', payload: { ...base, media }, files: group.map(({ file }, index) => ({ field: `file${index}`, path: file.path })) };
}

export function render(spec: Spec, at: { chat: number; topic?: number; replyTo?: number; ref?: string; viewOrigin?: string; botUsername?: string; labels?: Labels }): { steps: Step[]; warnings: Warning[] } {
	checkSpec(spec, at);
	const labels = at.labels ? checkLabels(at.labels) : defaultLabels;
	const base = { chat_id: at.chat, ...(at.topic !== undefined ? { message_thread_id: at.topic } : {}), ...(spec.silent ? { disable_notification: true } : {}) };
	const rows = [
		...(spec.answer && at.ref !== undefined ? answerRows(at.ref, spec.answer, undefined, false) : []),
		...(spec.view !== undefined && at.viewOrigin !== undefined ? [viewRow(at, { id: spec.view, origin: at.viewOrigin }, labels, at.ref)] : []),
	];
	const steps: Step[] = [{ role: 'body', call: { method: 'sendRichMessage', payload: { ...base, ...(at.replyTo !== undefined ? { reply_parameters: { message_id: at.replyTo } } : {}), rich_message: spec.body, ...markup(rows) } } }];
	const files = (spec.attach ?? []).map((file) => ({ file, kind: kindOf(file) }));
	for (const group of [files.filter(({ kind }) => kind !== 'document'), files.filter(({ kind }) => kind === 'document')]) {
		if (group.length > 0) steps.push({ role: 'files', call: filesCall(group, base) });
	}
	return { steps, warnings: specWarnings(spec, labels) };
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const escapeMarkdown = (text: string) => text.replace(/[&<>\\`*_[\]()#|~!]/g, (char) => ENTITIES[char] ?? `\\${char}`);

export function bodyLike(like: Body, text: string): Body {
	if ('blocks' in like) return { blocks: [{ type: 'paragraph', text }] };
	if ('html' in like) return { html: escapeHtml(text) };
	return { markdown: escapeMarkdown(text) };
}

const UNLINKED = '\u2060';
const unlinked = (text: string) => text.replace(/[@#$/.:+](?=\S)/g, (char) => `${char}${UNLINKED}`);
const pickMarkdown = (text: string) => escapeMarkdown(text).replace(/[$=]/g, (char) => `&#${char.charCodeAt(0)};`);

function withPicks(body: Body, picks: ShownPick[], labels: Labels): Body {
	if (picks.length === 0) return body;
	const lines = picks.map((pick) => {
		const { before, name, after } = pickLine(pick, labels);
		return { before, name: unlinked(name), after: unlinked(after) };
	});
	const added = (): Body => {
		if ('blocks' in body) return { blocks: [...body.blocks, ...lines.map(({ before, name, after }) => ({ type: 'paragraph' as const, text: [before, { type: 'bold' as const, text: name }, after] }))] };
		if ('html' in body) return { html: [body.html, ...lines.map(({ before, name, after }) => `<p>${escapeHtml(before)}<b>${escapeHtml(name)}</b>${escapeHtml(after)}</p>`)].join('\n') };
		return { markdown: [body.markdown, ...lines.map(({ before, name, after }) => `${pickMarkdown(before)}**${pickMarkdown(name)}**${pickMarkdown(after)}`)].join('\n\n') };
	};
	const whole = added();
	return messageBodyIssue(whole) ? body : whole;
}

function resolvedBody(original: Body, resolved: Body, labels: Labels): Body {
	const summary = escapeHtml(labels.question);
	const composed = (): Body => {
		if ('blocks' in original && 'blocks' in resolved) return { blocks: [...resolved.blocks, { type: 'details', summary: labels.question, blocks: original.blocks }] };
		if ('html' in original && 'html' in resolved) return { html: `${resolved.html}\n\n<details><summary>${summary}</summary>${original.html}</details>` };
		if ('markdown' in original && 'markdown' in resolved) return { markdown: `${resolved.markdown}\n\n<details><summary>${summary}</summary>\n\n${original.markdown}\n\n</details>` };
		throw new ShapeError('a resolved body needs the form of the question body');
	};
	const whole = composed();
	return messageBodyIssue(whole) ? resolved : whole;
}

export function renderEdit(target: { sent: Sent; body: Body } | Question, labels: Labels = defaultLabels, botUsername?: string): Call {
	if (labels !== defaultLabels) checkLabels(labels);
	if (!('v' in target)) {
		const { sent, body } = target;
		const issue = messageBodyIssue(body);
		if (issue) throw new ShapeError(issue);
		const rows = sent.view ? [viewRow({ chat: sent.chat, botUsername }, sent.view, labels, sent.ref)] : [];
		return { method: 'editMessageText', payload: { chat_id: sent.chat, message_id: sent.message, rich_message: body, ...markup(rows) } };
	}
	const question = target;
	const sent = 'sent' in question ? question.sent : undefined;
	if (!sent) throw new Error(`question ${question.ref} has no known message yet`);
	const { spec } = question;
	const answer = 'answer' in question ? question.answer : undefined;
	const picked = answer?.kind === 'choice' ? answer.index : undefined;
	const option = picked !== undefined && spec.answer.type === 'choice' ? spec.answer.options[picked] : undefined;
	const closed = question.status === 'closed';
	const resolved = question.status === 'closed' ? question.resolved : undefined;
	const pickedInView = option !== undefined && inView(spec.answer);
	const rows = [
		...(resolved || (closed && picked === undefined) ? [] : answerRows(question.ref, spec.answer, picked, closed)),
		...(sent.view ? [viewRow({ chat: sent.chat, botUsername }, sent.view, labels, question.ref, option?.tab, pickedInView ? `✓ ${option.label}` : labels.view, pickedInView)] : []),
	];
	const picks = picksOf(question);
	const body = resolved ? resolvedBody(spec.body, withPicks(resolved, picks, labels), labels) : withPicks(spec.body, picks, labels);
	const issue = messageBodyIssue(body);
	if (issue) throw new ShapeError(issue);
	return { method: 'editMessageText', payload: { chat_id: sent.chat, message_id: sent.message, rich_message: body, ...markup(rows) } };
}
