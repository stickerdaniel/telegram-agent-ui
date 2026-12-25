import type { Call, CallClass } from '../core/types.ts';

export type Ownership = 'own' | 'foreign' | 'missing';

const ANSWERS = new Map<string, Ownership>([
	['Bad Request: inline keyboard expected', 'own'],
	["Bad Request: message can't be edited", 'foreign'],
	['Bad Request: message to edit not found', 'missing'],
]);

export const probeCall = (chat: number, message: number): Call => ({ method: 'editMessageReplyMarkup', payload: { chat_id: chat, message_id: message, reply_markup: { force_reply: true } } });

export const deleteCall = (chat: number, message: number): Call => ({ method: 'deleteMessage', payload: { chat_id: chat, message_id: message } });

export const ownershipOf = (probed: CallClass): Ownership | undefined => (probed.kind === 'refused' ? ANSWERS.get(probed.reason) : undefined);

export const isGone = (deleted: CallClass) => deleted.kind === 'refused' && deleted.reason === 'Bad Request: message to delete not found';
