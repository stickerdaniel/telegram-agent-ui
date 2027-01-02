import { isInt } from '../core/check.ts';
import { classify } from '../core/classify.ts';
import type { Transport } from './fetch.ts';
import { failure, type TopicRefused, type TopicUncertain } from './topics.ts';

export async function pin(call: Transport, chat: number, message: number, pinned: boolean): Promise<{ kind: 'ok' } | TopicRefused | TopicUncertain> {
	if (!isInt(message) || message < 1) return { kind: 'refused', code: 'shape', reason: 'a message id is a positive number' };
	const method = pinned ? 'pinChatMessage' : 'unpinChatMessage';
	const result = classify(method, await call({ method, payload: { chat_id: chat, message_id: message, ...(pinned ? { disable_notification: true } : {}) } }));
	return result.kind === 'ok' ? { kind: 'ok' } : failure(result, method);
}
