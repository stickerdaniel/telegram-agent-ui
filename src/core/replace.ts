import { bodyLike, escapeHtml, unlinked } from './render.ts';
import { type Body, defaultLabels, type Labels } from './types.ts';

const SUPERGROUP = -1_000_000_000_000;

export type Successor = { chat: number; message: number; place?: string };
export type Replacement = { text: string; url?: string };

export const messageUrl = ({ chat, message }: Pick<Successor, 'chat' | 'message'>): string | undefined => (chat < SUPERGROUP ? `https://t.me/c/${SUPERGROUP - chat}/${message}` : undefined);

export function replacement(old: { chat: number }, next: Successor, labels: Labels = defaultLabels): Replacement {
	const { chat, place } = next;
	const url = messageUrl(next);
	const text = chat === old.chat || place === undefined ? labels.replaced : labels.replacedIn.includes('{chat}') ? labels.replacedIn.replace('{chat}', () => place) : `${labels.replacedIn} ${place}`;
	return { text, ...(url !== undefined ? { url } : {}) };
}

export function replacementBody(like: Body, { text, url }: Replacement): Body {
	const plain = bodyLike(like, text);
	if (url === undefined) return plain;
	if ('blocks' in plain) return { blocks: [{ type: 'paragraph', text: { type: 'url', text, url } }] };
	if ('html' in plain) return { html: `<a href="${escapeHtml(url)}">${plain.html}</a>` };
	return { markdown: `[${plain.markdown}](${url})` };
}

export const groupPlace = (title: string): string => unlinked(title);
