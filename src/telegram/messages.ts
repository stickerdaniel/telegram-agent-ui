import type { MessageOrigin } from '@grammyjs/types';
import { arrayOf, isInt, isNat, isRecord, isString, optional } from '../core/check.ts';
import { isUser } from '../core/guards.ts';
import { isGroup } from '../core/people.ts';
import type { Store, User } from '../core/types.ts';
import { readRenewed, renew, spent } from '../chat/listener.ts';
import { filesOf } from './inbound.ts';

export type InboundFile = { id: string; name?: string; bytes?: number };

export type Inbound =
	| { kind: 'message'; chat?: string; message: number; by: User | null; text?: string; caption?: string; replyTo?: number; ref?: string; files: InboundFile[] }
	| { kind: 'forward'; chat?: string; message: number; by: User | null; replyTo?: number; ref?: string; forwarded: { origin?: MessageOrigin; text?: string; caption?: string; links: string[]; files: InboundFile[] } }
	| { kind: 'reaction'; chat?: string; message: number; by: User; emoji: string[]; ref?: string };

export type StoredMessage = { v: 1; chat: number; epoch?: number; update: number; message: Inbound; attempts: number; error?: string };

export const MESSAGE_PREFIX = 'in:';
export const storedKey = ({ chat, epoch, update, message }: StoredMessage) => `${MESSAGE_PREFIX}${chat}:${message.message}${message.kind === 'reaction' ? `:${epoch ?? 0}:${update}` : ''}`;

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500) || 'no reason given';
const isFile = (value: unknown): value is InboundFile => isRecord(value) && isString(value.id) && optional(isString)(value.name) && optional(isNat)(value.bytes);
const isOrigin = (value: unknown): value is MessageOrigin => isRecord(value) && isString(value.type);
const copyFiles = (files: InboundFile[]) => files.map((file) => ({ ...file }));
const wordsOf = (value: Record<string, unknown>) => ({ ...(isString(value.text) ? { text: value.text } : {}), ...(isString(value.caption) ? { caption: value.caption } : {}) });
const contextOf = (value: Record<string, unknown>) => ({ ...(isString(value.chat) ? { chat: value.chat } : {}), ...(isNat(value.replyTo) ? { replyTo: value.replyTo } : {}), ...(isString(value.ref) ? { ref: value.ref } : {}) });

function parseInbound(found: unknown, chat: number): Inbound | undefined {
	if (!isRecord(found) || !isNat(found.message) || !optional(isString)(found.chat) || !optional(isNat)(found.replyTo) || !optional(isString)(found.ref)) return undefined;
	if (found.kind === 'reaction') return isUser(found.by) && arrayOf(isString)(found.emoji) ? { kind: 'reaction', message: found.message, by: { ...found.by }, emoji: [...found.emoji], ...contextOf(found) } : undefined;
	const by = isUser(found.by) ? { ...found.by } : isGroup(chat) ? null : { id: chat };
	if (found.kind === undefined && found.forwarded !== undefined) {
		const old = found.forwarded;
		if (!isRecord(old) || !optional(isString)(old.text) || !optional(isString)(old.caption) || !arrayOf(isFile)(found.files)) return undefined;
		return { kind: 'forward', message: found.message, by, ...contextOf(found), forwarded: { ...wordsOf(old), links: [], files: copyFiles(found.files) } };
	}
	if (found.kind === 'message' || found.kind === undefined) {
		if (!optional(isString)(found.text) || !optional(isString)(found.caption) || !arrayOf(isFile)(found.files)) return undefined;
		return { kind: 'message', message: found.message, by, ...wordsOf(found), ...contextOf(found), files: copyFiles(found.files) };
	}
	const forwarded = found.forwarded;
	if (found.kind !== 'forward' || !isRecord(forwarded) || !isOrigin(forwarded.origin) || !optional(isString)(forwarded.text) || !optional(isString)(forwarded.caption)) return undefined;
	if (!arrayOf(isString)(forwarded.links) || !arrayOf(isFile)(forwarded.files)) return undefined;
	return {
		kind: 'forward',
		message: found.message,
		by,
		...contextOf(found),
		forwarded: { origin: structuredClone(forwarded.origin), ...wordsOf(forwarded), links: [...forwarded.links], files: copyFiles(forwarded.files) },
	};
}

export function parseStoredMessage(value: unknown): StoredMessage | undefined {
	if (!isRecord(value) || value.v !== 1 || !isInt(value.chat) || !optional(isNat)(value.epoch) || !isNat(value.update) || !isNat(value.attempts) || !optional(isString)(value.error)) return undefined;
	const message = parseInbound(value.message, value.chat);
	if (!message) return undefined;
	return { v: 1, chat: value.chat, ...(value.epoch !== undefined ? { epoch: value.epoch } : {}), update: value.update, message, attempts: value.attempts, ...(value.error !== undefined ? { error: value.error } : {}) };
}

function linksOf(text: unknown, entities: unknown): string[] {
	if (!isString(text) || !Array.isArray(entities)) return [];
	return entities.flatMap((entity): string[] => {
		if (!isRecord(entity) || !isNat(entity.offset) || !isNat(entity.length)) return [];
		if (entity.type === 'url') return [text.slice(entity.offset, entity.offset + entity.length)];
		return entity.type === 'text_link' && isString(entity.url) ? [entity.url] : [];
	});
}

export function inbound(message: unknown, by: User | null, ref: string | undefined): Inbound | undefined {
	if (!isRecord(message) || !isNat(message.message_id)) return undefined;
	const replyTo = isRecord(message.reply_to_message) && isNat(message.reply_to_message.message_id) ? message.reply_to_message.message_id : undefined;
	const context = { ...(replyTo !== undefined ? { replyTo } : {}), ...(ref !== undefined ? { ref } : {}) };
	const files = filesOf(message).map(({ id, name, bytes }) => ({ id, ...(name !== undefined ? { name } : {}), ...(bytes !== undefined ? { bytes } : {}) }));
	const origin = message.forward_origin;
	if (origin === undefined) return { kind: 'message', message: message.message_id, by, ...wordsOf(message), ...context, files };
	if (!isOrigin(origin)) return undefined;
	const links = [...linksOf(message.text, message.entities), ...linksOf(message.caption, message.caption_entities)];
	return { kind: 'forward', message: message.message_id, by, ...context, forwarded: { origin: structuredClone(origin), ...wordsOf(message), links, files } };
}

function emojiOf(reaction: unknown): string | undefined {
	if (!isRecord(reaction)) return undefined;
	const { type, emoji, custom_emoji_id: custom } = reaction;
	const shown = type === 'emoji' ? emoji : type === 'custom_emoji' && isString(custom) ? `custom:${custom}` : type;
	return isString(shown) ? shown : undefined;
}

export function reacted(reaction: unknown, by: User | null, ref: string | undefined): Inbound | undefined {
	if (!isRecord(reaction) || !isNat(reaction.message_id) || !by || !Array.isArray(reaction.new_reaction)) return undefined;
	const emoji: unknown = reaction.new_reaction.map(emojiOf);
	return arrayOf(isString)(emoji) ? { kind: 'reaction', message: reaction.message_id, by, emoji, ...(ref !== undefined ? { ref } : {}) } : undefined;
}

const byArrival = (a: { stored: StoredMessage }, b: { stored: StoredMessage }) => (a.stored.epoch ?? 0) - (b.stored.epoch ?? 0) || a.stored.update - b.stored.update;

const seatOf = (key: string, { chat, message }: StoredMessage) => (message.kind === 'reaction' ? `${chat}:${message.message}:${message.by.id}` : key);

export function courier(store: Store, onMessage: (message: Inbound) => Promise<void>, log: (line: string) => void) {
	async function pass(restart: boolean): Promise<void> {
		const messages: { key: string; stored: StoredMessage; raw: Record<string, unknown> }[] = [];
		for (const key of await store.list(MESSAGE_PREFIX)) {
			const raw = await store.get(key);
			const stored = parseStoredMessage(raw);
			if (stored && isRecord(raw)) messages.push({ key, stored, raw });
			else log(`${key} breaks its type and stays in the store`);
		}
		messages.sort(byArrival);
		const baseline = (restart ? await renew(store, 'messages', messages.map(({ key, stored }) => ({ key, attempts: stored.attempts }))) : await readRenewed(store)).messages;
		const latest = new Map(messages.map(({ key, stored }) => [seatOf(key, stored), key]));
		for (const { key, stored, raw } of messages) {
			const outdated = latest.get(seatOf(key, stored)) !== key;
			if (outdated && stored.attempts > 0) {
				await store.delete(key);
				continue;
			}
			if (spent(stored.attempts, baseline[key])) continue;
			try {
				await onMessage(stored.message);
			} catch (error) {
				if (outdated) await store.delete(key);
				else await store.set(key, { ...raw, attempts: stored.attempts + 1, error: describe(error) });
				continue;
			}
			await store.delete(key);
		}
	}

	let running: Promise<void> | undefined;
	let again = false;
	let restartNext = false;
	return {
		deliver(options: { restart?: boolean } = {}): Promise<void> {
			again = true;
			if (options.restart) restartNext = true;
			running ??= (async () => {
				try {
					while (again) {
						again = false;
						const restart = restartNext;
						restartNext = false;
						await pass(restart);
					}
				} finally {
					running = undefined;
				}
			})();
			return running;
		},
	};
}
