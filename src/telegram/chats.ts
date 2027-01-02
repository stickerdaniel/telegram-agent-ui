import { isInt, isRecord } from '../core/check.ts';
import { classify } from '../core/classify.ts';
import type { Publishable } from '../core/types.ts';
import type { Transport } from './fetch.ts';
import { failure, type TopicRefused, type TopicUncertain } from './topics.ts';

export type Chats = Record<string, number>;

export const isChatName = (value: string) => /^[a-z][a-z0-9-]{0,31}$/.test(value);

export function parseChats(value: unknown, home: number): Chats | undefined {
	if (!isRecord(value)) return undefined;
	const chats: Chats = {};
	const taken = new Set([home]);
	for (const [name, id] of Object.entries(value)) {
		if (!isChatName(name) || !isInt(id) || taken.has(id)) return undefined;
		taken.add(id);
		chats[name] = id;
	}
	return chats;
}

export async function isAdmin(call: Transport, chat: number, bot: number): Promise<{ kind: 'ok'; admin: boolean } | TopicRefused | TopicUncertain> {
	const found = classify('getChat', await call({ method: 'getChat', payload: { chat_id: chat } }));
	if (found.kind !== 'ok') return failure(found, 'getChat');
	const member = classify('getChatMember', await call({ method: 'getChatMember', payload: { chat_id: chat, user_id: bot } }));
	if (member.kind !== 'ok') return failure(member, 'getChatMember');
	return { kind: 'ok', admin: isRecord(member.result) && member.result.status === 'administrator' };
}

export async function setChatPhoto(call: Transport, chat: number, photo: Publishable): Promise<{ kind: 'ok' } | TopicRefused | TopicUncertain> {
	const set = classify('setChatPhoto', await call({ method: 'setChatPhoto', payload: { chat_id: chat }, files: [{ field: 'photo', path: photo.path }] }, { photo }));
	return set.kind === 'ok' ? { kind: 'ok' } : failure(set, 'setChatPhoto');
}

export const CHAT_DESCRIPTION = { most: 255 } as const;

export async function setChatDescription(call: Transport, chat: number, description: string): Promise<{ kind: 'ok' } | TopicRefused | TopicUncertain> {
	const set = classify('setChatDescription', await call({ method: 'setChatDescription', payload: { chat_id: chat, description } }));
	return set.kind === 'ok' ? { kind: 'ok' } : failure(set, 'setChatDescription');
}
