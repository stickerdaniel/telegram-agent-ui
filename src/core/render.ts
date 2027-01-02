import type { InlineKeyboardButton, InputRichBlock } from '@grammyjs/types';
import { isRecord } from './check.ts';
import { checkLabels } from './labels.ts';
import { chooserOf, choicesOf, deciderOf, isGroup, isShared, nameOf, PICK_LIMITS, placed, plainText, waitingOf } from './people.ts';
import { checkSpec, linkIssue, messageBodyIssue, specWarnings } from './shape.ts';
import { type AnswerSpec, type Attachment, type Body, type Call, type ChoiceBinding, defaultLabels, type Labels, type Link, type Question, type Sent, ShapeError, type Spec, type Step, type Vote, type Warning } from './types.ts';
import type { VideoShape } from './video.ts';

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
	if (answer.type !== 'choice' || question.spec.view === undefined) return undefined;
	const options = answer.options.flatMap((option, index) => (option.tab !== undefined ? [{ index, label: option.label, tab: option.tab }] : []));
	if (options.length === 0 || new Set(options.map(({ tab }) => tab)).size < options.length) return undefined;
	return {
		options,
		once: answer.once === true,
		...(question.expiresAt !== undefined ? { expiresAt: question.expiresAt } : {}),
		...(question.status === 'closed' ? { closed: true } : {}),
	};
}

export const recommendedIn = (answer: AnswerSpec): number | undefined => {
	const index = answer.type === 'choice' ? answer.options.findIndex((option) => option.recommended) : -1;
	return index < 0 ? undefined : index;
};

export function answerRows(ref: string, answer: AnswerSpec, picked: number | undefined, onlyPicked: boolean, recommended = recommendedIn(answer)): InlineKeyboardButton[][] {
	if (answer.type !== 'choice' || answer.in === 'view') return [];
	const buttons = answer.options.flatMap((option, index): InlineKeyboardButton[] => {
		if (onlyPicked && index !== picked) return [];
		const style = picked === undefined ? (option.style ?? (index === recommended ? 'primary' : undefined)) : index === picked ? 'success' : undefined;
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

const linkRow = (link: Link | undefined): InlineKeyboardButton[][] => (link ? [[{ text: link.text, url: link.url }]] : []);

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

export function withShapes(steps: Step[], shapes: ReadonlyMap<string, VideoShape>): Step[] {
	const shapeAt = ({ files }: Call, index: number) => shapes.get(files?.[index]?.path ?? '');
	return steps.map((step) => {
		const { call } = step;
		if (call.method === METHOD.video) return { ...step, call: { ...call, payload: { ...call.payload, ...shapeAt(call, 0) } } };
		if (call.method !== 'sendMediaGroup' || !Array.isArray(call.payload.media)) return step;
		const media = call.payload.media.map((item: unknown, index) => (isRecord(item) && item.type === 'video' ? { ...item, ...shapeAt(call, index) } : item));
		return { ...step, call: { ...call, payload: { ...call.payload, media } } };
	});
}

export function render(spec: Spec, at: { chat: number; topic?: number; replyTo?: number; ref?: string; viewOrigin?: string; botUsername?: string; labels?: Labels }): { steps: Step[]; warnings: Warning[] } {
	checkSpec(spec, at);
	const labels = at.labels ? checkLabels(at.labels) : defaultLabels;
	const base = { chat_id: at.chat, ...(at.topic !== undefined ? { message_thread_id: at.topic } : {}), ...(spec.silent ? { disable_notification: true } : {}) };
	const rows = [
		...(spec.answer && at.ref !== undefined ? answerRows(at.ref, spec.answer, undefined, false) : []),
		...(spec.view !== undefined && at.viewOrigin !== undefined ? [viewRow(at, { id: spec.view, origin: at.viewOrigin }, labels, at.ref)] : []),
		...linkRow(spec.link),
	];
	const steps: Step[] = [{ role: 'body', call: { method: 'sendRichMessage', payload: { ...base, ...(at.replyTo !== undefined ? { reply_parameters: { message_id: at.replyTo } } : {}), rich_message: spec.body, ...markup(rows) } } }];
	const files = (spec.attach ?? []).map((file) => ({ file, kind: kindOf(file) }));
	for (const group of [files.filter(({ kind }) => kind !== 'document'), files.filter(({ kind }) => kind === 'document')]) {
		if (group.length > 0) steps.push({ role: 'files', call: filesCall(group, base) });
	}
	return { steps, warnings: specWarnings(spec, labels) };
}

export type AppButton = { text: string; url: string };

export const withAppButton = (steps: Step[], { text, url }: AppButton): Step[] =>
	steps.map((step) => (step.role === 'body' ? { ...step, call: { ...step.call, payload: { ...step.call.payload, ...markup([[{ text, web_app: { url } }]]) } } } : step));

export const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const escapeMarkdown = (text: string) => text.replace(/[&<>\\`*_[\]()#|~!]/g, (char) => ENTITIES[char] ?? `\\${char}`);

export function bodyLike(like: Body, text: string): Body {
	if ('blocks' in like) return { blocks: [{ type: 'paragraph', text }] };
	if ('html' in like) return { html: escapeHtml(text) };
	return { markdown: escapeMarkdown(text) };
}

const UNLINKED = '\u2060';
export const unlinked = (text: string) => text.replace(/[@#$/.:+](?=\S)/g, (char) => `${char}${UNLINKED}`);
const LONG_WORD = /\S{16}(?=[\p{L}\p{N}])/gu;
const breakable = (text: string) => text.replace(LONG_WORD, '$&\u200b');
const cellText = (text: string) => unlinked(breakable(text)) || UNLINKED;

type Run = { text: string; bold?: true };
type Row = Run[][];

const bold = (text: string): Run => ({ text, bold: true });
const namesOf = (choices: Vote[]): Run[] => choices.flatMap((choice, index) => [...(index > 0 ? [{ text: ', ' }] : []), bold(chooserOf(choice))]);

function settledOption(question: Question, choices: Vote[]): number | undefined {
	const decider = deciderOf(question.spec);
	const [first] = decider === undefined ? choices : choices.filter(({ by }) => by.id === decider);
	return first && (decider !== undefined || choices.every(({ answer }) => answer.index === first.answer.index)) ? first.answer.index : undefined;
}

export function pickedIn(question: Question): number | undefined {
	if (question.mark !== undefined) {
		const index = optionsOf(question.spec.answer).findIndex((option) => option.label === question.mark);
		return index < 0 ? undefined : index;
	}
	if (question.status === 'closed' && isShared(question)) return settledOption(question, choicesOf(question));
	return 'answer' in question && question.answer?.kind === 'choice' ? question.answer.index : undefined;
}

export const isAnsweredInChat = (question: Question) => question.status === 'closed' && (question.mark !== undefined || question.answer?.kind === 'text');

export const optionsOf = (answer: AnswerSpec) => (answer.type === 'choice' ? answer.options : []);

function markRows(question: Question, labels: Labels): InlineKeyboardButton[][] {
	if (!isAnsweredInChat(question)) return [];
	return [[{ text: `✓ ${question.mark ?? labels.answered}`, callback_data: callbackData(question.ref, optionsOf(question.spec.answer).length), style: 'success' }]];
}

function tableRows(question: Question, labels: Labels): Row[] {
	const { answer } = question.spec;
	if (answer.type !== 'choice' || !isShared(question)) return [];
	const choices = choicesOf(question);
	const options = answer.options.map((option, index) => ({ index, label: plainText(option.label), picked: choices.filter((choice) => choice.answer.index === index) }));
	if (question.status === 'closed') {
		const settled = pickedIn(question);
		return options
			.filter(({ picked }) => picked.length > 0)
			.sort((one, other) => Number(other.index === settled) - Number(one.index === settled))
			.map(({ index, label, picked }) => [[bold(index === settled ? `✓ ${label}` : label)], namesOf(picked)]);
	}
	const waiting = waitingOf(question).map(nameOf).join(', ');
	const recommended = question.recommended ?? recommendedIn(answer);
	return [
		...options.flatMap(({ index, label, picked }): Row[] => [
			[[bold(label), ...(index === recommended ? [{ text: ' ⭐' }] : [])], namesOf(picked)],
			...picked.flatMap((choice): Row[] => {
				const said = plainText(choice.answer.comment ?? '', PICK_LIMITS.comment);
				return said === '' ? [] : [[[bold(`${placed(labels.wantsChanges, '{name}', chooserOf(choice))}:`), { text: ` “${said}”` }]]];
			}),
		]),
		...(waiting === '' ? [] : [[[{ text: labels.waiting }], [{ text: waiting }]]]),
	];
}

function tableBlock(rows: Row[]): InputRichBlock<never> {
	const cells = rows.map((row) =>
		row.map((runs) => ({
			text: runs.length === 0 ? cellText('') : runs.map((run) => (run.bold ? { type: 'bold' as const, text: cellText(run.text) } : cellText(run.text))),
			...(row.length === 1 ? { colspan: 2 } : {}),
			align: 'left' as const,
			valign: 'middle' as const,
		})),
	);
	return { type: 'table', cells, is_bordered: true };
}

function tableHtml(rows: Row[]): string {
	const cell = (runs: Run[]) => (runs.length === 0 ? cellText('') : runs.map((run) => (run.bold ? `<b>${escapeHtml(cellText(run.text))}</b>` : escapeHtml(cellText(run.text)))).join(''));
	const lines = rows.map((row) => `<tr>${row.map((runs) => `<td${row.length === 1 ? ' colspan="2"' : ''}>${cell(runs)}</td>`).join('')}</tr>`);
	return `<table bordered>${lines.join('')}</table>`;
}

function withTable(body: Body, rows: Row[]): Body {
	if (rows.length === 0) return body;
	if ('blocks' in body) return { blocks: [...body.blocks, tableBlock(rows)] };
	if ('html' in body) return { html: `${body.html}\n${tableHtml(rows)}` };
	return { markdown: `${body.markdown}\n\n${tableHtml(rows)}` };
}

export function questionBody(question: Question, labels: Labels, table = true): { body: Body; table: boolean } {
	const base = (question.status === 'closed' ? question.resolved : undefined) ?? question.spec.body;
	const tabled = table ? withTable(base, tableRows(question, labels)) : base;
	const shown = messageBodyIssue(tabled) ? base : tabled;
	return { body: base === question.spec.body ? shown : resolvedBody(question.spec.body, shown, labels), table: shown !== base };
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

export function renderEdit(target: { sent: Sent; body: Body } | Question, labels: Labels = defaultLabels, botUsername?: string, table = true): Call {
	if (labels !== defaultLabels) checkLabels(labels);
	if (!('v' in target)) {
		const { sent, body } = target;
		const issue = messageBodyIssue(body) ?? (sent.link && linkIssue(sent.link));
		if (issue) throw new ShapeError(issue);
		const rows = [...(sent.view ? [viewRow({ chat: sent.chat, botUsername }, sent.view, labels, sent.ref)] : []), ...linkRow(sent.link)];
		return { method: 'editMessageText', payload: { chat_id: sent.chat, message_id: sent.message, rich_message: body, ...markup(rows) } };
	}
	const question = target;
	const sent = 'sent' in question ? question.sent : undefined;
	if (!sent) throw new Error(`question ${question.ref} has no known message yet`);
	const { spec } = question;
	const picked = pickedIn(question);
	const option = picked !== undefined && spec.answer.type === 'choice' ? spec.answer.options[picked] : undefined;
	const closed = question.status === 'closed';
	const shown = questionBody(question, labels, table);
	const pickedInView = option !== undefined && inView(spec.answer) && !shown.table;
	const rows = [
		...(closed && picked === undefined ? markRows(question, labels) : answerRows(question.ref, spec.answer, picked, closed && !question.correctable, question.recommended)),
		...(sent.view ? [viewRow({ chat: sent.chat, botUsername }, sent.view, labels, question.ref, option?.tab, pickedInView ? `✓ ${option.label}` : labels.view, pickedInView)] : []),
	];
	const issue = messageBodyIssue(shown.body);
	if (issue) throw new ShapeError(issue);
	return { method: 'editMessageText', payload: { chat_id: sent.chat, message_id: sent.message, rich_message: shown.body, ...markup(rows) } };
}
