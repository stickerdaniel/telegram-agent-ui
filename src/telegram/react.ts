import { isInt } from '../core/check.ts';
import { classify } from '../core/classify.ts';
import type { Transport } from './fetch.ts';

export type ReactResult = { kind: 'ok' } | { kind: 'refused'; code: 'server' | 'token' | 'busy' | 'shape'; reason: string } | { kind: 'uncertain'; reason: string };

const VARIATION_SELECTOR = /\uFE0F/g;

export async function react(call: Transport, chat: number, message: number, emoji?: string): Promise<ReactResult> {
	if (!isInt(message) || message < 1) return { kind: 'refused', code: 'shape', reason: 'a message id is a positive number' };
	const reaction = emoji === undefined ? [] : [{ type: 'emoji', emoji: emoji.replace(VARIATION_SELECTOR, '') }];
	const result = classify('setMessageReaction', await call({ method: 'setMessageReaction', payload: { chat_id: chat, message_id: message, reaction } }));
	if (result.kind === 'refused') return { kind: 'refused', code: result.code, reason: `setMessageReaction was refused: ${result.reason}` };
	if (result.kind === 'retry') return { kind: 'refused', code: 'busy', reason: 'setMessageReaction asked to wait: try again later' };
	return result.kind === 'uncertain' ? { kind: 'uncertain', reason: 'setMessageReaction got no answer' } : { kind: 'ok' };
}
