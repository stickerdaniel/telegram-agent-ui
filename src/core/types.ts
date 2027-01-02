import type { InputRichBlock, Update } from '@grammyjs/types';

export type { Update };

export type Body = { markdown: string } | { html: string } | { blocks: InputRichBlock<never>[] };

export type Spec = {
	body: Body;
	answer?: AnswerSpec;
	attach?: Attachment[];
	view?: string;
	link?: Link;
	silent?: boolean;
};

export type Link = { text: string; url: string };

export type AnswerSpec = { type: 'choice'; options: Option[]; layout?: 'rows' | 'row'; once?: boolean; in?: 'chat' | 'view'; decider?: number } | { type: 'text'; once?: boolean };
export type Option = { label: string; value?: string; style?: 'primary' | 'danger'; tab?: string; recommended?: true };
export type Attachment = { path: string; as?: 'photo' | 'video' | 'document'; caption?: string };

export type Sent = { chat: number; topic?: number; message: number; date?: number; files: number[]; ref?: string; view?: { id: string; origin: string }; link?: Link };

export type Answer = { kind: 'choice'; index: number; label: string; value?: string; comment?: string; entered?: true } | { kind: 'text'; text: string };
export type User = { id: number; name?: string };
export type Vote = { by: User; answer: Extract<Answer, { kind: 'choice' }>; at: number };
export type StoredVote = Vote & { seq?: number };
export type ShownPick = { by?: string; user?: number; label: string; comment?: string };
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Question = {
	v: 1;
	ref: string;
	spec: Spec & { answer: AnswerSpec };
	chat: number;
	topic?: number;
	viewOrigin?: string;
	allow: number[];
	expiresAt?: number;
	seq: number;
	applied: string[];
	shown: { want: number; done: number; failures: number; retryAt?: number; recheckAt?: number; error?: string };
	delivery: { seq: number; attempts: number; error?: string };
	votes?: StoredVote[];
	people?: User[];
	recommended?: number;
	meta?: Json;
	bindingOwed?: true;
	correctable?: true;
	mark?: string;
	replacedBy?: string;
	createdAt: number;
} & (
	| { status: 'sending' }
	| { status: 'open'; sent: Sent }
	| { status: 'answered'; sent: Sent; answer: Answer; by: User; answeredAt: number; previous?: Answer }
	| { status: 'closed'; sent?: Sent; resolved?: Body; answer?: Answer; by?: User; answeredAt?: number; previous?: Answer }
);

export type CallResponse = { ok: true; result: unknown } | { ok: false; status: number; description: string; retryAfter?: number; migratedTo?: number } | { noAnswer: true };
export type CallClass = { kind: 'ok'; result: unknown } | { kind: 'unchanged' } | { kind: 'refused'; code: 'server' | 'token'; reason: string } | { kind: 'retry'; at?: number } | { kind: 'uncertain' };

export type QuestionEvent =
	| { type: 'ask'; spec: Question['spec']; ref: string; chat: number; topic?: number; viewOrigin?: string; allow: number[]; expiresAt?: number; meta?: Json }
	| { type: 'sent'; sent: Sent }
	| { type: 'input'; update: Update }
	| { type: 'edit'; body: Body }
	| { type: 'close'; body?: Body; correctable?: true; mark?: string }
	| { type: 'shown'; want: number; outcome: CallClass }
	| { type: 'delivered'; seq: number; error?: string }
	| { type: 'choice'; id: string; user: User; index: number; at: number; comment?: string; entered?: true }
	| { type: 'clear'; user: number };

export type ChoiceBinding = { options: { index: number; label: string; tab: string }[]; once: boolean; expiresAt?: number; closed?: boolean; desk?: true };
export type StoredChoice = { key: string; view: string; ref: string; id: string; index: number; user: User; at: number; asked?: string; desk?: true; comment?: string };

export type Handled =
	| { kind: 'ignored' }
	| { kind: 'stale'; reason: 'unknown' | 'closed' | 'forbidden' | 'repeat' }
	| { kind: 'answered'; ref: string; seq: number; answer: Answer; by: User; at: number; previous?: Answer; votes?: Vote[]; meta?: Json }
	| ({ kind: 'vote'; ref: string } & Vote);

export type Call = { method: string; payload: Record<string, unknown>; files?: { field: string; path: string }[] };
export type Step = { call: Call; role: 'body' | 'files' };

export type Warning = {
	code: 'no-question-mark' | 'table-candidate' | 'answer-hint' | 'options-not-tabs' | 'tabs-without-roles' | 'unconfirmed-message' | 'not-shown' | 'replaced-answered';
	message: string;
};

export type Outcome =
	| { kind: 'ok'; sent?: Sent; ref?: string; status?: 'pending' | 'answered' | 'closed'; warnings: Warning[] }
	| { kind: 'dry'; steps: Step[]; warnings: Warning[] }
	| { kind: 'partial'; sent: Sent; ref?: string; failed: { step: number; class: 'refused' | 'uncertain'; reason: string }; warnings: Warning[] }
	| {
			kind: 'refused';
			code: 'shape' | 'guard' | 'unknown-ref' | 'unconfirmed-message' | 'open-question' | 'ref-conflict' | 'forbidden' | 'closed' | 'origin' | 'chat' | 'no-listener' | 'busy' | 'server' | 'token' | 'outside-roots' | 'secret-file' | 'publish-root' | 'view-host';
			reason: string;
	  }
	| { kind: 'uncertain'; ref?: string; reason: string };

export type UndeletedMessage = { message: number; class: 'refused' | 'uncertain'; reason: string };
export type Deletion =
	| { kind: 'ok'; deleted: number[]; missing: number[] }
	| { kind: 'dry'; messages: number[]; missing: number[] }
	| { kind: 'partial'; deleted: number[]; missing: number[]; failed: UndeletedMessage[] }
	| Extract<Outcome, { kind: 'refused' | 'uncertain' }>;

export type Publishable = { path: string; type: string; size: number; stream(): ReadableStream<Uint8Array>; bytes(): Promise<Uint8Array>; close(): Promise<void> };
export type Readable = { kind: 'ok'; files: Publishable[] } | { kind: 'refused'; code: 'outside-roots' | 'secret-file' | 'publish-root' | 'shape'; reason: string };

export type TabRole = 'option' | 'comparison';
export type StoredView = { v: 1; title?: string; tabs: { label: string; content: StoredContent; role?: TabRole; recommended?: true }[] };
export type StoredContent = { markdown: string; media?: Record<string, number> } | { diff: string } | { page: string; raw?: true; script?: true } | { gallery: { media: number; type: string; caption?: string }[] };
export type PreparedView = { view: StoredView; media: { type: string; bytes: Uint8Array }[] };
export type HostRefusal = { kind: 'refused'; reason: string; status?: number };

export type ViewClient = {
	put(prepared: PreparedView, options?: { id?: string; ttlDays?: number }): Promise<{ kind: 'ok'; id: string; url: string; expiresAt: number } | HostRefusal | { kind: 'uncertain'; id: string; reason: string }>;
	context(id: string, ref: string, body: Body, choice?: ChoiceBinding, picks?: ShownPick[]): Promise<{ kind: 'ok' } | { kind: 'missing' } | HostRefusal>;
	has(id: string): Promise<{ kind: 'present'; tabs: string[]; options?: string[]; recommended?: string; expiresAt: number } | { kind: 'missing' } | HostRefusal>;
	delete(id: string): Promise<{ kind: 'ok' } | { kind: 'missing' } | HostRefusal>;
	version(): Promise<{ kind: 'ok'; formats: string[] } | HostRefusal>;
	choices(): Promise<{ kind: 'ok'; choices: StoredChoice[] } | HostRefusal>;
	removeChoice(key: string): Promise<{ kind: 'ok' } | HostRefusal>;
	watch?(onChoice: () => void): ChoiceWatch;
};

export type ChoiceWatch = { open(): boolean; close(): void };

export class ShapeError extends Error {
	override name = 'ShapeError';
}

export class TokenRefused extends Error {
	override name = 'TokenRefused';
}

export class LockTimeout extends Error {
	override name = 'LockTimeout';
}

export type Store = {
	get(key: string): Promise<unknown | undefined>;
	set(key: string, value: unknown): Promise<void>;
	delete(key: string): Promise<void>;
	list(prefix: string): Promise<string[]>;
	lock<T>(key: string, fn: () => Promise<T>, options?: { wait?: number }): Promise<T>;
};

export type Labels = {
	yes: string;
	no: string;
	repeat: string;
	answered: string;
	answeredInChat: string;
	closed: string;
	unknown: string;
	waiting: string;
	voted: string;
	wantsChanges: string;
	forbidden: string;
	question: string;
	ack: string;
	missed: string;
	view: string;
	viewRecommended: string;
	viewSelected: string;
	viewGone: string;
	viewExpired: string;
	viewChanged: string;
	viewError: string;
	allow: string;
	deny: string;
	expired: string;
	replaced: string;
	replacedIn: string;
	tooLong: string;
	tooLongDenied: string;
	choose: string;
	chooseChanged: string;
	confirmChanged: string;
	changePrompt: string;
	cancel: string;
	chosen: string;
	viewLate: string;
	viewLinkBlocked: string;
	viewFormBlocked: string;
	viewCopied: string;
	viewLeft: string;
	viewRestore: string;
	viewLoading: string;
	viewSending: string;
	viewRetry: string;
	viewUnsent: string;
	viewOutside: string;
	viewMediaError: string;
	viewMediaOld: string;
	viewMediaGone: string;
	viewEnlarge: string;
	viewShrink: string;
	secretButton: string;
	secretAsker: string;
	secretOnce: string;
	secretHours: string;
	secretMinutes: string;
	secretReceived: string;
	secretLoading: string;
	secretNote: string;
	secretOptional: string;
	secretShow: string;
	secretMissing: string;
	secretTooLong: string;
	secretLeft: string;
	secretLastMinute: string;
	secretSend: string;
	secretSending: string;
	secretAgain: string;
	secretClose: string;
	secretUnsent: string;
	secretUnknown: string;
	secretBusy: string;
	secretRejected: string;
	secretLarge: string;
	secretKept: string;
	secretDone: string;
	secretDoneNext: string;
	secretSent: string;
	secretEmpty: string;
	secretUsed: string;
	secretUsedNext: string;
	secretUsedAt: string;
	secretExpired: string;
	secretExpiredNext: string;
	secretUnanswered: string;
	secretNotSent: string;
	secretOffline: string;
	secretOfflineNext: string;
	secretNetwork: string;
	secretNetworkNext: string;
	secretDenied: string;
	secretDeniedNext: string;
	secretOutside: string;
	secretOutsideNext: string;
	secretUnused: string;
	secretCancelled: string;
	hintWords: readonly string[];
};

export const defaultLabels: Readonly<Labels> = Object.freeze({
	yes: 'Yes',
	no: 'No',
	repeat: 'Already answered',
	answered: 'Answered',
	answeredInChat: 'Answered in the chat. Reply to change it.',
	closed: 'This question is closed',
	unknown: 'This question is unknown',
	waiting: 'Not yet',
	voted: 'Your vote: {option}',
	wantsChanges: '{name} wants changes',
	forbidden: 'You may not answer this question',
	question: 'Question',
	ack: '👍',
	missed: 'The listener was away for more than 150 s. Taps from that time are lost, tap again.',
	view: 'Open view',
	viewRecommended: 'Recommended',
	viewSelected: 'Chosen',
	viewGone: 'This view is gone. Ask for a new one in the chat.',
	viewExpired: 'This view expired. Open it again from the chat.',
	viewChanged: 'This view changed. Open it again from the chat.',
	viewError: 'This view could not load.',
	allow: 'Allow',
	deny: 'Deny',
	expired: 'Expired without an answer.',
	replaced: 'Replaced by a newer question',
	replacedIn: 'Replaced by a newer question in {chat}',
	tooLong: 'This request is too long for Telegram. Answer it in the terminal.',
	tooLongDenied: 'This request is too long for Telegram, so it was denied.',
	choose: 'Choose {option}',
	chooseChanged: '{option} with changes',
	confirmChanged: 'Choose {option} with changes',
	changePrompt: 'What should change?',
	cancel: 'Cancel',
	chosen: 'Sent. It shows on the message once applied.',
	viewLate: 'This question is not on the view yet.',
	viewLinkBlocked: 'This link does not open here: {address}',
	viewFormBlocked: 'This form cannot be sent here.',
	viewCopied: 'Copied: {address}',
	viewLeft: 'This page left the view.',
	viewRestore: 'Show the page again',
	viewLoading: 'Loading',
	viewSending: 'Sending',
	viewRetry: 'Try again',
	viewUnsent: 'Your answer may not have arrived.',
	viewOutside: 'This view opens from its button in the chat.',
	viewMediaError: 'This image or video could not load.',
	viewMediaOld: 'Open the view again from the chat to see this image or video.',
	viewMediaGone: 'This image or video is not available. Ask for it in the chat.',
	viewEnlarge: 'Enlarge picture',
	viewShrink: 'Close picture',
	secretButton: 'Open form',
	secretAsker: 'Asked by {asker}',
	secretOnce: 'Works once, within 24 h.',
	secretHours: '{count} h',
	secretMinutes: '{count} min',
	secretLoading: 'Loading',
	secretNote: 'Only the machine that asked can read what you send. It forgets it after {time}.',
	secretOptional: '{label} (optional)',
	secretShow: 'Show {label}',
	secretMissing: 'Fill this in first',
	secretTooLong: 'At most {count} characters',
	secretLeft: '{time} left',
	secretLastMinute: 'Under 1 min left',
	secretSend: 'Send',
	secretSending: 'Sending',
	secretAgain: 'Try again',
	secretClose: 'Close',
	secretUnsent: 'Not sent, the machine that asked is offline.',
	secretUnknown: 'No answer yet. This page sends it again by itself.',
	secretBusy: 'Not sent, another submission is on its way. Try again in a moment.',
	secretRejected: 'Not sent, the machine that asked could not open it.',
	secretLarge: 'Not sent, this is too long. Shorten it.',
	secretKept: 'What you typed is still here.',
	secretDone: 'Received',
	secretDoneNext: 'The agent can continue.',
	secretSent: 'Sent',
	secretEmpty: 'Left empty',
	secretUsed: 'This form was already used',
	secretUsedNext: 'It works once. If that was not you, reply in the chat.',
	secretUsedAt: 'Used at {time}',
	secretExpired: 'This form has expired',
	secretExpiredNext: 'Nothing was sent. Reply in the chat if the agent still needs it.',
	secretUnanswered: 'No answer came before the end. The message in the chat says Received if it arrived.',
	secretNotSent: 'Not sent',
	secretOffline: 'The machine that asked is offline',
	secretOfflineNext: 'The form opens here once it is back.',
	secretNetwork: 'No connection',
	secretNetworkNext: 'This page tries again by itself.',
	secretDenied: 'This form does not open',
	secretDeniedNext: 'Open it again from its message in the chat, or ask for a new one there.',
	secretOutside: 'This form opens in Telegram',
	secretOutsideNext: 'Open it from its message in the chat.',
	secretReceived: 'Received. It is forgotten after {time}.',
	secretUnused: 'Expired. Nothing was received.',
	secretCancelled: 'Cancelled. Nothing was received.',
	hintWords: Object.freeze(['tap', 'press', 'click', 'button', 'buttons', 'reply with']),
});
