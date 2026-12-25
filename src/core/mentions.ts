import { isRecord, isString } from './check.ts';
import { WRAPS } from './rich.ts';
import type { Body } from './types.ts';

export type Mentions = { names: string[]; ids: string[] };

const SAFE = '\0';
const JOIN = '\x01';

const HTTP = String.raw`https?:\/\/(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d{2,4})?(?:[\/?#][^\s\x00-\x1f()<>"'$\x60\\]*)?`;
const GAP = String.raw`[ \t\n]`;
const ATTRIBUTE = String.raw`${GAP}+[a-z_:][\w:.-]*(?:${GAP}*=${GAP}*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?`;
const TAG = String.raw`<!---?>|<!--[\s\S]*?-->|<\/?[a-z][\w-]*(?:${ATTRIBUTE})*${GAP}*\/?>`;
const CUT_TAG = String.raw`<(?=[!?]|[a-z][a-z\d+.-]*:|\/?[a-z][\w-]*(?:${ATTRIBUTE})*${GAP}*(?:[a-z_:][\w:.-]*${GAP}*=${GAP}*(?:"[^"]*|'[^']*)?)?$)`;
const elements = (inside: string) => String.raw`<(?<element>code|pre)(?:${GAP}+class="[\w -]*")?${GAP}*>${inside}*<\/\k<element>${GAP}*>|<a${GAP}+href=(?<quote>["'])${HTTP}\k<quote>${GAP}*>${inside}*<\/a${GAP}*>`;
const SPAN = String.raw`(?<ticks>\x60+)(?!\x60)[\s\S]*?[^\x60]\k<ticks>(?!\x60)`;
const AUTOLINK = String.raw`<${HTTP}>|<(?:[\w.+-]*[a-z\d])@(?:[a-z\d-]+\.)+[a-z]{2,}>`;
const SEEN = String.raw`(?<seen><[a-z][a-z\d+.-]+:[^\s<>\x60\\*~[\]]*>)`;
const TORN = String.raw`(?<torn>\\<(?=[a-z\/!?])|${CUT_TAG})`;
const LINK = String.raw`(?<!!)\[(?:[^[\]\x60\\<]|\\[^<]|\x60[^\x60]+\x60(?!\x60))*\]\(${HTTP}\)`;
const MATH = String.raw`(?<![\w$])\$[^\s$\x60\\<]+\$(?![\w$])`;
const ESCAPE = String.raw`\\[!-%'-\/:;=-?[-\x60{-~]`;

const reader = (...parts: string[]) => new RegExp(parts.join('|'), 'gi');
const IN_HTML = reader(`(?<safe>${elements('[^<]')})`, TAG);
const IN_MARKDOWN = reader(ESCAPE, `(?<safe>${elements(String.raw`[^<\x60\\]`)}|${SPAN}|${AUTOLINK}|${LINK}|${MATH})`, TAG, SEEN, TORN, String.raw`(?<open>\x60+)`, String.raw`[*~[\]]`);
const IN_DOUBT = reader(ESCAPE, `(?<safe>${elements(String.raw`[^<\x60\\]`)})`, TAG, SEEN, TORN, String.raw`[*~[\]]`);
const IN_RAW = reader(ESCAPE, TAG, SEEN, `(?<torn>${CUT_TAG})`, String.raw`[*~[\]]`);

const BLOCK_TAG = /^<\/?(?:aside|blockquote|br|caption|cite|details|figcaption|figure|footer|h[1-6]|hr|li|ol|p|pre|summary|table|td|th|tr|ul)(?![\w-])/i;
const HTML_LINE = /^(?:[\s>*+\-\d.)]|\[[ x]\])*<(?!https?:)[a-z\/!?]/i;
const COMMENT_LINE = /^(?:[\s>*+\-\d.)]|\[[ x]\])*<[!?]/i;
const PRE_LINE = /^(?:[\s>*+\-\d.)]|\[[ x]\])*<(?:pre|script|style|textarea)(?:[\s>]|$)/i;
const PRE_END = /<\/(?:pre|script|style|textarea)>/i;
const UNDERLINED = /(?<![\p{L}\p{N}_\\])(_{1,3})(@\w*[^\W_])\1(?!\w)/gu;
const BLANK = /^[ \t]*$/;
const TICKS = /`{3}/;
const ANY_FENCE = /^(?:[\s>*+\-\d.)]|\[[ x]\]|\[\^[^\]]+\]:)*(?:`{3,}[^`]*|~{3,}.*)$/i;
const FENCE = /^( {0,3})(`{3,})[^`]*$/;
const TABLE_LINE = /^(?=.*\|)[\s>|:-]*-[\s|:-]*$/;
const CELL = /(?<!\\)\|/;

const CUT_NAME = /@\w*`*(?:<\/\w+\s*>|\]\([^)]*\))?$/;
const safe = (text: string) => (CUT_NAME.test(text) ? `${SAFE}@` : SAFE);

function tag(text: string): string {
	if (/tg:|\balt\b/i.test(decode(text))) return `${SAFE}${text}${SAFE}`;
	return BLOCK_TAG.test(text) ? ' ' : JOIN;
}

function decode(text: string): string {
	return text.replace(/&(?:#(?:x([\da-f]+)|(\d+))|commat);?/gi, (entity: string, hex?: string, decimal?: string) => {
		const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(decimal ?? 64);
		return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
	});
}

function inline(text: string, pattern: RegExp): { text: string; open: boolean; torn: boolean } {
	let open = false;
	let torn = false;
	const hidden: string[] = [];
	const read = text.replace(pattern, (found: string, ...rest: unknown[]) => {
		const groups = rest.at(-1);
		if (isRecord(groups) && groups.safe !== undefined) return safe(found);
		if (isRecord(groups) && groups.seen !== undefined) return found;
		if (isRecord(groups) && groups.torn !== undefined) {
			torn = true;
			return found;
		}
		if (found.startsWith('`')) open = true;
		if (found.startsWith('<')) {
			if (pattern === IN_DOUBT || pattern === IN_RAW) hidden.push(inline(found.slice(1), IN_RAW).text);
			return tag(found);
		}
		if (found.startsWith('\\')) return found.slice(1);
		return found.startsWith('`') ? found : JOIN;
	});
	return { text: [read, ...hidden].join(' '), open, torn };
}

const readHtml = (html: string) => decode(inline(html, IN_HTML).text);

function closingFence(lines: string[], from: number, indent: string, ticks: string): number | undefined {
	const closes = new RegExp(`^ {0,3}${ticks}\`*[ \\t]*$`);
	const end = lines.findIndex((line, index) => index > from && closes.test(line));
	const shorter = (line: string) => !line.includes(ticks) && !line.includes('~~~');
	const plain = (line: string, index: number) => (BLANK.test(line) || line.startsWith(indent)) && (index === 0 || from + index === end || !ANY_FENCE.test(line) || shorter(line));
	return end > 0 && lines.slice(from, end + 1).every(plain) ? end : undefined;
}

function readMarkdown(markdown: string): string {
	const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
	const tables = lines.some((line) => TABLE_LINE.test(line));
	const read: string[] = [];
	let raw = false;
	let pre = false;
	let torn = false;
	let adrift = false;
	let html = false;
	let open = false;
	const take = (text: string): string => {
		const pattern = raw || pre || torn ? IN_RAW : html || open ? IN_DOUBT : IN_MARKDOWN;
		const first = inline(pattern === IN_MARKDOWN ? text.replace(UNDERLINED, '*$2*') : text, pattern);
		open ||= first.open || (pattern === IN_RAW && text.includes('`'));
		torn ||= first.torn;
		return (first.torn ? inline(text, IN_RAW) : first.open ? inline(text, IN_DOUBT) : first).text;
	};
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? '';
		if (BLANK.test(line)) {
			torn = false;
			html = false;
			open = false;
		}
		raw ||= COMMENT_LINE.test(line);
		pre ||= PRE_LINE.test(line);
		html ||= HTML_LINE.test(line);
		const [, indent, ticks] = (!raw && !pre && !torn && !adrift && !html && FENCE.exec(line)) || [];
		const end = indent !== undefined && ticks !== undefined ? closingFence(lines, index, indent, ticks) : undefined;
		if (end !== undefined) {
			read.push(SAFE);
			index = end;
			open = false;
			continue;
		}
		if (ANY_FENCE.test(line)) {
			const rest = line.replace(/`{3,}|~{3,}/g, ' ');
			adrift = true;
			open ||= rest.includes('`');
			read.push(take(rest));
			continue;
		}
		open ||= adrift && TICKS.test(line);
		const row = tables ? line.split(CELL).map(take).join('|') : take(line);
		read.push(row.replace(/\|\||==/g, JOIN));
		if (PRE_END.test(line)) pre = false;
	}
	return decode(read.join('\n'));
}

function readBlocks(node: unknown, found: Mentions, urls: string[]): string {
	const read = (value: unknown): string => {
		if (isString(value)) return value;
		if (Array.isArray(value)) return value.map(read).join('');
		if (!isRecord(value)) return '';
		const { type, url } = value;
		if (type === 'code' || type === 'pre' || type === 'mathematical_expression') return safe(read(value.text));
		if (type === 'text_mention') found.ids.push(String(isRecord(value.user) ? value.user.id : undefined));
		if (type === 'mention' && isString(value.username)) found.names.push(value.username.replace(/^@/, ''));
		if (type === 'url' && isString(url)) {
			if (new RegExp(`^${HTTP}$`, 'i').test(url)) return safe(read(value.text));
			urls.push(url);
		}
		if (isString(type) && (Object.hasOwn(WRAPS, type) || type === 'text_mention' || type === 'date_time' || type === 'custom_emoji')) return `${JOIN}${read(value.text ?? value.alternative_text)}${JOIN}`;
		const { type: _type, media: _media, ...fields } = value;
		return ` ${Object.values(fields).map(read).join(' ')} `;
	};
	return read(node);
}

export function namesIn(text: string): string[] {
	return [...text.matchAll(/(?<![\p{L}\p{N}])@((?:\x01*\w)*)(\x01*[\0<])?/gu)].flatMap(([, spelled = '', cut]) => {
		const whole = spelled.replaceAll(JOIN, '');
		if (cut !== undefined) return [`${whole}…`];
		return [whole, whole.replace(/_+$/, ''), spelled.split(JOIN)[0] ?? ''].filter((name) => name.length >= 3 && name.length <= 32);
	});
}

const idsIn = (text: string) => [...text.matchAll(/tg:(?:\/\/)?user(?![\w-])[^\s"'<>)\0\x01]*/gi)].map(([link]) => /^tg:\/\/user\?id=(\d+)$/i.exec(link)?.[1] ?? link);

export function mentionsIn(body: Body): Mentions {
	const found: Mentions = { names: [], ids: [] };
	const urls: string[] = [];
	const text = 'blocks' in body ? readBlocks(body.blocks, found, urls) : 'html' in body ? readHtml(body.html) : readMarkdown(body.markdown);
	return { names: [...new Set([...found.names, ...namesIn(text)])], ids: [...new Set([...found.ids, ...idsIn([text, ...urls].join(' '))])] };
}

export function mentionIssue(strangers: Mentions, here: { users: readonly number[]; usernames: readonly string[]; silent: readonly string[] }, inCaption: boolean): string {
	const { users, usernames, silent } = here;
	const named = [...strangers.names.map((name) => `@${name}`), ...strangers.ids.map((id) => (/^-?\d+$/.test(id) ? `the user id ${id}` : id))].join(', ');
	const known = usernames.length > 0 ? `The usernames that work here are ${usernames.map((name) => `@${name}`).join(', ')}` : 'Nobody here has a username';
	const problem = silent.length > 0 ? `the message would mention ${named}, and Telegram did not say who ${silent.join(', ')} is, so this may be a stranger` : `the message would mention a stranger: ${named}. ${known}`;
	const advice = inCaption ? 'A caption takes no code and no link, so write the name there without the @. In a body, mention' : 'Mention';
	return `${problem}. ${advice} a person without a username by the user id, one of ${users.join(', ')}: [Dana](tg://user?id=${users[0]}) in Markdown, <a href="tg://user?id=${users[0]}">Dana</a> in HTML. Write a package name and anything else that is no person as code`;
}
