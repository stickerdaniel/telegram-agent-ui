import { LIMITS } from './shape.ts';
import type { Labels, Question, ShownPick, User, Vote } from './types.ts';

export const PICK_LIMITS = { name: 32, comment: 200 } as const;

const UNSEEN = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

export function plainText(text: string, most = Number.POSITIVE_INFINITY): string {
	const letters = [...text.replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim()];
	return letters.length > most ? `${letters.slice(0, most - 1).join('').trimEnd()}…` : letters.join('');
}

export const isMark = (text: string) => text !== '' && text.length <= LIMITS.label && plainText(text) === text;

export const placed = (label: string, slot: string, value: string) => (label.includes(slot) ? label.replaceAll(slot, () => value) : `${label} ${value}`);

const BLANK = /[\p{Default_Ignorable_Code_Point}\u2800\s]/gu;

const ENTERED = '💬';
const ownName = (user: User) => (user.name ?? '').replaceAll(ENTERED, '');

export const isNamed = (user: User) => plainText(ownName(user)).replace(BLANK, '') !== '';

export const nameOf = (user: User) => (isNamed(user) ? plainText(ownName(user), PICK_LIMITS.name) : String(user.id));

export const chooserOf = ({ by, answer }: Vote) => `${nameOf(by)}${answer.entered ? ` ${ENTERED}` : ''}`;

export const isGroup = (chat: number) => chat < 0;

export const isShared = (at: { chat: number; allow: readonly number[] }) => isGroup(at.chat) && at.allow.length > 1;

export const identity = (at: { chat: number; allow: readonly number[] }, user: User): User => (isShared(at) ? { id: user.id } : user);

export const deciderOf = (spec: Pick<Question['spec'], 'answer'>) => (spec.answer.type === 'choice' ? spec.answer.decider : undefined);

export const votesOf = (question: Question): { votes?: Vote[] } => (question.votes ? { votes: question.votes.map(({ by, answer, at }) => ({ by: identity(question, by), answer, at })) } : {});

export function choicesOf(question: Question): Vote[] {
	const { answer, by, answeredAt: at } = 'answer' in question ? question : {};
	const made = [...(answer?.kind === 'choice' && by && at !== undefined ? [{ by, answer, at }] : []), ...(question.votes ?? [])];
	return question.allow.flatMap((id) => made.find((choice) => choice.by.id === id) ?? []);
}

export function waitingOf(question: Question): User[] {
	if (question.status === 'closed' || (question.status === 'answered' && question.spec.answer.once)) return [];
	const made = choicesOf(question);
	return (question.people ?? []).filter((person) => !made.some((choice) => choice.by.id === person.id));
}

export function picksOf(question: Question, labels: Pick<Labels, 'waiting'>): ShownPick[] {
	const shared = isShared(question);
	const picks = choicesOf(question).map((choice): ShownPick => {
		const comment = plainText(choice.answer.comment ?? '');
		return { ...(shared ? { by: chooserOf(choice) } : {}), user: choice.by.id, label: choice.answer.label, ...(comment !== '' ? { comment } : {}) };
	});
	return shared ? [...picks, ...waitingOf(question).map((person) => ({ by: nameOf(person), user: person.id, label: labels.waiting }))] : picks;
}
