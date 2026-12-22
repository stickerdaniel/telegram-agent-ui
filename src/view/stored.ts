import { arrayOf, isBool, isInt, isNat, isRecord, isString, optional, storable } from '../core/check.ts';
import { isBody, isUser } from '../core/guards.ts';
import { CHOICE_ID, LIMITS, questionBodyIssue, REF, VIEW_ID } from '../core/shape.ts';
import type { Body, ChoiceBinding, StoredView, StoredChoice, TabRole } from '../core/types.ts';

export const VERSION = '0.1.3';
export const VIEW_FORMATS: readonly number[] = [1];
export const HOST_FORMATS: readonly (number | string)[] = [...VIEW_FORMATS, 'answers', 'roles'];
export const CHOICE_LIMITS = { perRef: 32, life: 86_400_000, deskIndex: 79, comment: 2000 } as const;

const MIB = 1024 * 1024;
const DAY = 86_400_000;
const KV_OPERATIONS = 1000;
export const VIEW_LIMITS = { valueBytes: 25 * MIB, media: KV_OPERATIONS - 3, ahead: 3651 * DAY } as const;

export const MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];
export const isMediaType = (value: unknown): value is MediaType => MEDIA_TYPES.some((type) => type === value);

export const GENERATION = /^[A-Za-z0-9_-]{1,32}$/;
export const INDEX = /^(0|[1-9]\d{0,2})$/;

export const keys = {
	view: (id: string) => `v:${id}`,
	manifest: (id: string, generation: string) => `g:${id}:${generation}`,
	media: (id: string, generation: string, index: number) => `m:${id}:${generation}:${index}`,
	context: (id: string, ref: string) => `c:${id}:${ref}`,
	choice: (id: string, ref: string, choice: string) => `a:${id}:${ref}:${choice}`,
	choices: (id?: string, ref?: string) => (id !== undefined && ref !== undefined ? `a:${id}:${ref}:` : 'a:'),
};

export function parseChoiceKey(key: string): { view: string; ref: string; id: string } | undefined {
	const [prefix, view, ref, id, ...rest] = key.split(':');
	if (prefix !== 'a' || rest.length > 0 || view === undefined || ref === undefined || id === undefined) return undefined;
	return VIEW_ID.test(view) && REF.test(ref) && CHOICE_ID.test(id) ? { view, ref, id } : undefined;
}

export type MediaEntry = { type: MediaType; size: number };
export type ViewRecord = { v: 1; generation: string; expiresAt: number; media: MediaEntry[]; view: StoredView };
export type ManifestRecord = { v: 1; expiresAt: number; media: MediaEntry[] };
export type ContextRecord = { v: 1; expiresAt: number; body: Body; choice?: ChoiceBinding };
export type ChoiceRecord = Pick<StoredChoice, 'index' | 'user' | 'at' | 'desk' | 'comment'> & { v: 1; expiresAt: number };

export function sniff(bytes: Uint8Array): MediaType | undefined {
	const starts = (offset: number, ...expected: number[]) => expected.every((byte, index) => bytes[offset + index] === byte);
	if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
	if (starts(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
	if (starts(0, 0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
	if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
	if (starts(4, 0x66, 0x74, 0x79, 0x70)) return 'video/mp4';
	return undefined;
}

const isMediaEntry = (value: unknown): value is MediaEntry => isRecord(value) && Object.keys(value).length === 2 && isMediaType(value.type) && isInt(value.size);

export function mediaIssue(media: unknown): string | undefined {
	if (!arrayOf(isMediaEntry)(media)) return `media is a list of { type, size } with a type of ${MEDIA_TYPES.join(', ')}`;
	if (media.length > VIEW_LIMITS.media) return `a view has at most ${VIEW_LIMITS.media} media, this one ${media.length}`;
	if (media.some((entry) => entry.size < 1 || entry.size > VIEW_LIMITS.valueBytes)) return `a media file has 1 byte to ${VIEW_LIMITS.valueBytes} bytes`;
	return undefined;
}

function mapIssue(map: unknown, media: readonly MediaEntry[]): string | undefined {
	if (map === undefined) return undefined;
	if (!isRecord(map)) return 'the media of a Markdown tab map destinations to media indexes';
	for (const [destination, index] of Object.entries(map)) {
		if (!isNat(index)) return `the Markdown image ${destination} names no media index`;
		const entry = media[index];
		if (!entry) return `the Markdown image ${destination} names media ${index}, and the view has ${media.length}`;
		if (!entry.type.startsWith('image/')) return `the Markdown image ${destination} names media ${index}, which is ${entry.type}, no image`;
	}
	return undefined;
}

function contentIssue(content: unknown, media: readonly MediaEntry[]): string | undefined {
	if (isRecord(content) && 'markdown' in content && Object.keys(content).every((key) => key === 'markdown' || key === 'media')) {
		return isString(content.markdown) ? mapIssue(content.media, media) : 'markdown is text';
	}
	if (isRecord(content) && 'page' in content && Object.keys(content).every((key) => key === 'page' || key === 'raw' || key === 'script')) {
		if (!isString(content.page)) return 'page is text';
		if (content.raw !== undefined && content.raw !== true) return 'raw is true or absent';
		if (content.script !== undefined && content.script !== true) return 'script is true or absent';
		return content.script !== true && /<script/i.test(content.page) ? 'a page may hold no <script without script: true' : undefined;
	}
	if (!isRecord(content) || Object.keys(content).length !== 1) return 'a tab content is one of markdown, diff, page and gallery';
	if ('diff' in content) return isString(content.diff) ? undefined : 'diff is text';
	if (!('gallery' in content) || !Array.isArray(content.gallery) || content.gallery.length === 0) return 'a gallery is a list of 1 or more media';
	for (const item of content.gallery) {
		if (!isRecord(item) || !isNat(item.media) || !isString(item.type) || !optional(isString)(item.caption)) return 'a gallery item is { media, type, caption? }';
		if (Object.keys(item).some((key) => key !== 'media' && key !== 'type' && key !== 'caption')) return 'a gallery item is { media, type, caption? }';
		const entry = media[item.media];
		if (!entry) return `a gallery names media ${item.media}, and the view has ${media.length}`;
		if (entry.type !== item.type) return `a gallery names media ${item.media} as ${item.type}, and it is ${entry.type}`;
	}
	return undefined;
}

const MOST_OPTIONS = 26;
export const isTabRole = (value: unknown): value is TabRole => value === 'option' || value === 'comparison';

export function rolesIssue(tabs: readonly { label: string; role?: unknown; recommended?: unknown }[]): string | undefined {
	const wrong = tabs.find((tab) => tab.role !== undefined && !isTabRole(tab.role));
	if (wrong) return `tab "${wrong.label}": role is option or comparison`;
	const stray = tabs.find((tab) => tab.recommended === true && tab.role !== 'option');
	if (stray) return `tab "${stray.label}" is recommended, and only a tab with the role option can be`;
	const bare = tabs.find((tab) => tab.role === undefined);
	const roled = tabs.find((tab) => tab.role !== undefined);
	if (bare && roled) return `tab "${bare.label}" has no role, and tab "${roled.label}" has one: give every tab the role option or comparison, or none`;
	const [first, second] = tabs.filter((tab) => tab.recommended === true);
	if (first && second) return `the tabs "${first.label}" and "${second.label}" are both recommended, and a view recommends one option`;
	const options = tabs.filter((tab) => tab.role === 'option').length;
	return options > MOST_OPTIONS ? `a view has at most ${MOST_OPTIONS} options, this one ${options}` : undefined;
}

const TAB_KEYS = new Set(['label', 'content', 'role', 'recommended']);

const LONGEST_RECORD = { generation: '-'.repeat(32), expiresAt: 9_999_999_999_999 };

const viewBytes = (media: readonly MediaEntry[]) => VIEW_LIMITS.valueBytes - encode({ v: 1, ...LONGEST_RECORD, media, view: 0 }).length + 1;

export function viewIssue(view: unknown, media: readonly MediaEntry[]): string | undefined {
	if (!isRecord(view) || !storable(view)) return 'the view is no JSON object';
	if (Object.keys(view).some((key) => key !== 'v' && key !== 'title' && key !== 'tabs')) return 'a view is { v, title?, tabs }';
	if (!optional(isString)(view.title)) return 'title is text';
	const { tabs } = view;
	if (!Array.isArray(tabs) || tabs.length < 1) return 'a view has 1 tab or more';
	const labels = new Set<string>();
	const checked: { label: string; role?: unknown; recommended?: unknown }[] = [];
	for (const tab of tabs) {
		if (!isRecord(tab) || Object.keys(tab).some((key) => !TAB_KEYS.has(key)) || !isString(tab.label)) return 'a tab is { label, content, role?, recommended? }';
		if (tab.recommended !== undefined && tab.recommended !== true) return `tab "${tab.label}": recommended is true or absent`;
		if (tab.label.length < 1) return 'a tab label has 1 character or more';
		if (labels.has(tab.label)) return `the tab label "${tab.label}" is used twice`;
		labels.add(tab.label);
		checked.push({ label: tab.label, role: tab.role, recommended: tab.recommended });
		const issue = contentIssue(tab.content, media);
		if (issue) return issue;
	}
	const roles = rolesIssue(checked);
	if (roles !== undefined) return roles;
	const bytes = new TextEncoder().encode(JSON.stringify(view)).length;
	const most = viewBytes(media);
	if (bytes > most) return `a view without its media has at most ${most} bytes as JSON next to ${media.length} media, this one ${bytes}`;
	return undefined;
}

const isStoredView = (value: unknown, media: readonly MediaEntry[]): value is StoredView => isRecord(value) && value.v === 1 && viewIssue(value, media) === undefined;

export const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

export function decode(bytes: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
	} catch {
		return undefined;
	}
}

export function parseViewRecord(value: unknown): ViewRecord | undefined {
	if (!isRecord(value) || value.v !== 1 || !isString(value.generation) || !GENERATION.test(value.generation) || !isNat(value.expiresAt)) return undefined;
	const { media, view } = value;
	if (mediaIssue(media) !== undefined || !arrayOf(isMediaEntry)(media) || !isStoredView(view, media)) return undefined;
	return { v: 1, generation: value.generation, expiresAt: value.expiresAt, media, view };
}

export function parseManifest(value: unknown): ManifestRecord | undefined {
	if (!isRecord(value) || value.v !== 1 || !isNat(value.expiresAt) || mediaIssue(value.media) !== undefined || !arrayOf(isMediaEntry)(value.media)) return undefined;
	return { v: 1, expiresAt: value.expiresAt, media: value.media };
}

export function contextIssue(body: unknown): string | undefined {
	if (!isBody(body)) return 'a context is a body: { markdown }, { html } or { blocks }';
	return questionBodyIssue(body, LIMITS.body);
}

const isBound = (value: unknown): value is ChoiceBinding['options'][number] =>
	isRecord(value) && Object.keys(value).length === 3 && isNat(value.index) && isString(value.label) && isString(value.tab);

export function bindingIssue(binding: unknown, tabs: readonly string[]): string | undefined {
	if (!isRecord(binding) || Object.keys(binding).some((key) => key !== 'options' && key !== 'once' && key !== 'expiresAt' && key !== 'closed' && key !== 'desk')) return 'a binding is { options, once, expiresAt?, closed? }';
	const { options } = binding;
	if (!isBool(binding.once) || !optional(isNat)(binding.expiresAt) || !optional(isBool)(binding.closed) || (binding.desk !== undefined && binding.desk !== true) || !arrayOf(isBound)(options)) return 'a binding is { options: [{ index, label, tab }], once, expiresAt?, closed? }';
	const [least, most] = binding.desk ? [1, CHOICE_LIMITS.deskIndex + 1] : LIMITS.options;
	const maxIndex = binding.desk ? CHOICE_LIMITS.deskIndex : most - 1;
	const maxLabel = binding.desk ? 64 : LIMITS.label;
	if (options.length < least || options.length > most) return `a binding has ${least} to ${most} options, this one ${options.length}`;
	const seen = { indexes: new Set<number>(), tabs: new Set<string>() };
	for (const option of options) {
		if (option.index > maxIndex || seen.indexes.has(option.index)) return `the option index ${option.index} is above ${maxIndex} or named twice`;
		if (option.label.length < 1 || option.label.length > maxLabel) return `an option label has 1 to ${maxLabel} characters: "${option.label}"`;
		if (!tabs.includes(option.tab)) return `the view has no tab "${option.tab}"`;
		if (seen.tabs.has(option.tab)) return `the tab "${option.tab}" is bound twice`;
		seen.indexes.add(option.index);
		seen.tabs.add(option.tab);
	}
	return undefined;
}

export const optionTabs = (tabs: readonly { label: string; role?: TabRole }[]): string[] | undefined =>
	tabs.some((tab) => tab.role !== undefined) ? tabs.flatMap((tab) => (tab.role === 'option' ? [tab.label] : [])) : undefined;

export const sameTabs = (one: readonly string[], other: readonly string[]) => one.length === other.length && one.every((tab, index) => tab === other[index]);

export const isBinding = (value: unknown, tabs: readonly string[]): value is ChoiceBinding => bindingIssue(value, tabs) === undefined;

export const boundTabs = (value: unknown) => (isRecord(value) && arrayOf(isBound)(value.options) ? value.options.map((option) => option.tab) : []);

export function parseContext(value: unknown): ContextRecord | undefined {
	if (!isRecord(value) || value.v !== 1 || !isNat(value.expiresAt) || contextIssue(value.body) !== undefined || !isBody(value.body)) return undefined;
	const { choice } = value;
	const binding = choice === undefined ? undefined : isBinding(choice, boundTabs(choice)) ? choice : null;
	if (binding === null) return undefined;
	return { v: 1, expiresAt: value.expiresAt, body: value.body, ...(binding !== undefined ? { choice: binding } : {}) };
}

export const isChoiceComment = (value: unknown): value is string => isString(value) && value.length <= CHOICE_LIMITS.comment && value.trim() !== '';

export function parseChoiceRecord(value: unknown): ChoiceRecord | undefined {
	if (!isRecord(value) || value.v !== 1 || !isNat(value.expiresAt) || !isNat(value.index) || !isUser(value.user) || !isNat(value.at)) return undefined;
	const { user, desk, comment } = value;
	if (desk !== undefined && desk !== true) return undefined;
	if (comment !== undefined && !isChoiceComment(comment)) return undefined;
	return { v: 1, expiresAt: value.expiresAt, index: value.index, user: { id: user.id, ...(user.name !== undefined ? { name: user.name } : {}) }, at: value.at, ...(desk ? { desk } : {}), ...(comment !== undefined ? { comment } : {}) };
}

export type ViewUpload = { generation: string; expiresAt: number; media: MediaEntry[]; view: StoredView };

export function parseUpload(value: unknown, now: number): { ok: true; upload: ViewUpload } | { ok: false; kind: 'format' | 'shape'; reason: string } {
	const shape = (reason: string) => ({ ok: false, kind: 'shape', reason }) as const;
	if (!isRecord(value)) return shape('the upload is { generation, expiresAt, media, view }');
	if (Object.keys(value).some((key) => key !== 'generation' && key !== 'expiresAt' && key !== 'media' && key !== 'view')) return shape('the upload is { generation, expiresAt, media, view }');
	const { generation, expiresAt, media, view } = value;
	if (!isString(generation) || !GENERATION.test(generation)) return shape('generation is 1 to 32 characters of [A-Za-z0-9_-]');
	if (!isNat(expiresAt) || expiresAt <= now || expiresAt > now + VIEW_LIMITS.ahead) return shape(`expiresAt is a time in ms within the next ${VIEW_LIMITS.ahead / DAY} days`);
	const issue = mediaIssue(media);
	if (issue !== undefined || !arrayOf(isMediaEntry)(media)) return shape(issue ?? 'media breaks its type');
	if (!isRecord(view)) return shape('the view is no JSON object');
	if (!VIEW_FORMATS.some((format) => format === view.v)) return { ok: false, kind: 'format', reason: `this host accepts the view formats ${VIEW_FORMATS.join(', ')}, and the view has ${JSON.stringify(view.v)}` };
	const viewProblem = viewIssue(view, media);
	if (viewProblem !== undefined || !isStoredView(view, media)) return shape(viewProblem ?? 'the view breaks its type');
	return { ok: true, upload: { generation, expiresAt, media, view } };
}

export const isViewId = (id: string) => VIEW_ID.test(id);
export const isRef = (ref: string) => REF.test(ref);

export const tabLabels = (view: StoredView) => view.tabs.map((tab) => tab.label);

const MARKUP = /<!--|<[!?/]|<([a-z][^\t\n\f />]*)/gi;
const RAW_TEXT = new Set(['style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
const SCRIPT_DATA = /<!--|-->|<(\/?)script(?=[\t\n\f />])/gi;

function tagEnd(text: string, from: number): number {
	let value = false;
	for (let at = from; at < text.length; at++) {
		const char = text[at];
		if (char === '>') return at + 1;
		if (char === '=') value = true;
		else if (value && (char === '"' || char === "'")) {
			const close = text.indexOf(char, at + 1);
			if (close < 0) return -1;
			at = close;
			value = false;
		} else if (!'\t\n\f '.includes(char ?? '')) value = false;
	}
	return -1;
}

function commentEnd(text: string, from: number): number {
	const short = /^-?>/.exec(text.slice(from, from + 2));
	if (short) return from + short[0].length;
	const end = /--!?>/g;
	end.lastIndex = from;
	const found = end.exec(text);
	return found === null ? -1 : found.index + found[0].length;
}

function scriptEnd(text: string, from: number): number {
	const token = new RegExp(SCRIPT_DATA.source, 'gi');
	token.lastIndex = from;
	let state: 'data' | 'escaped' | 'double' = 'data';
	for (let found = token.exec(text); found !== null; found = token.exec(text)) {
		if (found[0] === '<!--') {
			if (state === 'data' && !/^-*>/.test(text.slice(token.lastIndex, token.lastIndex + 64))) state = 'escaped';
		} else if (found[0] === '-->') state = 'data';
		else if (found[1] === '/') {
			if (state !== 'double') return found.index;
			state = 'escaped';
		} else if (state === 'escaped') state = 'double';
	}
	return -1;
}

export function inlineScripts(page: string): string[] {
	const text = page.replace(/\r\n?/g, '\n');
	const markup = new RegExp(MARKUP.source, 'gi');
	const scripts: string[] = [];
	for (let found = markup.exec(text); found !== null; found = markup.exec(text)) {
		const after = found.index + found[0].length;
		const name = found[1]?.toLowerCase();
		const next = name !== undefined ? tagEnd(text, after) : found[0] === '<!--' ? commentEnd(text, after) : text.indexOf('>', after) + 1;
		if (next <= 0 || name === 'plaintext') break;
		markup.lastIndex = next;
		if (name === 'script') {
			const end = scriptEnd(text, next);
			if (end < 0) break;
			const script = text.slice(next, end);
			scripts.push(script);
			if (script.includes('<![CDATA[')) scripts.push(script.replace(/<!\[CDATA\[|\]\]>/g, ''));
			markup.lastIndex = end;
		} else if (name !== undefined && RAW_TEXT.has(name)) {
			const closing = new RegExp(`</${name}(?=[\\t\\n\\f />])`, 'gi');
			closing.lastIndex = next;
			const close = closing.exec(text);
			if (close === null) break;
			markup.lastIndex = close.index;
		}
	}
	return scripts;
}

export const viewScripts = (view: StoredView) => view.tabs.flatMap(({ content }) => ('page' in content && content.script === true ? inlineScripts(content.page) : []));
