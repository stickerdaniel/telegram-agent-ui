import type { Labels, Question, ShownPick, User, Vote } from './types.ts';

export const PICK_LIMITS = { name: 32, comment: 200 } as const;

const UNSEEN = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

export function plainText(text: string, most = Number.POSITIVE_INFINITY): string {
	const letters = [...text.replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim()];
	return letters.length > most ? `${letters.slice(0, most - 1).join('').trimEnd()}…` : letters.join('');
}

export const placed = (label: string, slot: string, value: string) => (label.includes(slot) ? label.replaceAll(slot, () => value) : `${label} ${value}`);

const BLANK = /[\p{Default_Ignorable_Code_Point}\u2800\s]/gu;

export function nameOf(user: User): string {
	const name = plainText(user.name ?? '', PICK_LIMITS.name);
	return name.replace(BLANK, '') === '' ? String(user.id) : name;
}

export const isGroup = (chat: number) => chat < 0;

export const isShared = (at: { chat: number; allow: readonly number[] }) => isGroup(at.chat) && at.allow.length > 1;

export const identity = (at: { chat: number; allow: readonly number[] }, user: User): User => (isShared(at) ? { id: user.id } : user);

export const deciderOf = (spec: Pick<Question['spec'], 'answer'>) => (spec.answer.type === 'choice' ? spec.answer.decider : undefined);

export const votesOf = (question: Question): { votes?: Vote[] } => (question.votes ? { votes: question.votes.map((vote) => ({ ...vote, by: identity(question, vote.by) })) } : {});

export function picksOf(question: Question): ShownPick[] {
	if (!isShared(question)) return [];
	const { answer, by } = 'answer' in question ? question : {};
	const pick = (from: Vote): ShownPick => {
		const comment = plainText(from.answer.comment ?? '');
		return { by: nameOf(from.by), label: from.answer.label, ...(comment !== '' ? { comment } : {}) };
	};
	return [...(answer?.kind === 'choice' && by ? [{ ...pick({ answer, by, at: 0 }), counts: true as const }] : []), ...(question.votes ?? []).map(pick)];
}

export function pickLine(pick: ShownPick, labels: Pick<Labels, 'vote'>): { before: string; name: string; after: string } {
	const [before = '', after = ''] = pick.counts ? ['✓ '] : placed(labels.vote, '{name}', '\n').split('\n');
	const comment = pick.comment === undefined ? '' : `, “${plainText(pick.comment, PICK_LIMITS.comment)}”`;
	return { before, name: pick.by, after: `${after}: ${pick.label}${comment}` };
}
