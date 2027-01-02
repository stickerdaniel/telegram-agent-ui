import { arrayOf, isInt, isJson, isNat, isRecord, isString, optional, storable } from './check.ts';
import { isAnswer, isBody, isDelivery, isSent, isShown, isSpec, isUser, isVote } from './guards.ts';
import { deciderOf, isMark } from './people.ts';
import { APPLIED_WINDOW } from './reduce.ts';
import { isOrigin, metaIssue, questionBodyIssue, REF, sameForm, specIssue } from './shape.ts';
import type { Answer, Body, Question, Sent, StoredVote, User } from './types.ts';

type Defined<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] } & { [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined> };

function defined<T extends object>(from: T): Defined<T> {
	return Object.fromEntries(Object.entries(from).filter(([, value]) => value !== undefined)) as Defined<T>;
}

export function parseQuestion(value: unknown): Question | undefined {
	if (!storable(value) || !isRecord(value) || value.v !== 1) return undefined;
	const { ref, spec, chat, topic, viewOrigin, allow, expiresAt, seq, applied, shown, delivery, meta, createdAt, status, bindingOwed, correctable, mark, votes, people, recommended, replacedBy } = value;
	if (!isString(ref) || !REF.test(ref) || !isSpec(spec) || !isInt(chat) || !optional(isInt)(topic) || !optional(isString)(viewOrigin)) return undefined;
	if (!arrayOf(isInt)(allow) || !optional(isNat)(expiresAt) || !isNat(seq) || !isNat(createdAt) || !optional(isJson)(meta) || (meta !== undefined && metaIssue(meta) !== undefined)) return undefined;
	if (!arrayOf(isString)(applied) || applied.length > APPLIED_WINDOW) return undefined;
	if (!isShown(shown) || shown.done > shown.want || !isDelivery(delivery) || delivery.seq > seq) return undefined;
	const answerSpec = spec.answer;
	if (!answerSpec || specIssue(spec) !== undefined) return undefined;
	if ((viewOrigin !== undefined) !== (spec.view !== undefined) || (viewOrigin !== undefined && !isOrigin(viewOrigin))) return undefined;

	const decider = deciderOf({ answer: answerSpec });
	if (decider !== undefined && !allow.includes(decider)) return undefined;

	const isOwnSent = (value: unknown): value is Sent =>
		isSent(value) && value.chat === chat && value.ref === ref && value.message > 0 && value.view?.id === spec.view && value.view?.origin === viewOrigin;
	const isOwnAnswer = (value: unknown): value is Answer =>
		isAnswer(value) && (value.kind === 'text' ? answerSpec.type === 'text' : answerSpec.type === 'choice' && value.index < answerSpec.options.length);
	const isOwnVotes = (value: unknown): value is StoredVote[] =>
		arrayOf(isVote)(value) && value.length > 0 && value.every((vote: StoredVote, index) => optional(isNat)(vote.seq) && isOwnAnswer(vote.answer) && allow.includes(vote.by.id) && value.findIndex((other) => other.by.id === vote.by.id) === index);
	if (!optional(isOwnVotes)(votes)) return undefined;
	const isPeople = (value: unknown): value is User[] => arrayOf(isUser)(value) && value.length === allow.length && value.every((person, index) => person.id === allow[index]);
	if (!optional(isPeople)(people)) return undefined;
	if (!optional(isNat)(recommended) || (recommended !== undefined && (answerSpec.type !== 'choice' || recommended >= answerSpec.options.length))) return undefined;
	const { sent, answer, by, answeredAt, previous, resolved } = value;
	if (!optional(isOwnSent)(sent) || !optional(isOwnAnswer)(answer) || !optional(isOwnAnswer)(previous) || !optional(isUser)(by) || !optional(isNat)(answeredAt)) return undefined;
	if (!optional((body: unknown): body is Body => isBody(body) && sameForm(body, spec.body) && questionBodyIssue(body) === undefined)(resolved)) return undefined;
	if (answer !== undefined && sent === undefined) return undefined;
	if ((answer === undefined) !== (by === undefined) || (answer === undefined) !== (answeredAt === undefined)) return undefined;
	if (decider !== undefined && by !== undefined && by.id !== decider) return undefined;
	const answerer = decider ?? by?.id;
	if (votes && (answerer === undefined || votes.some((vote) => vote.by.id === answerer))) return undefined;
	if (previous !== undefined && (answer === undefined || seq < 2)) return undefined;
	if (bindingOwed !== undefined && (bindingOwed !== true || status !== 'closed')) return undefined;
	if (correctable !== undefined && (correctable !== true || status !== 'closed' || answer === undefined)) return undefined;

	if (!optional(isString)(mark) || (mark !== undefined && (!isMark(mark) || status !== 'closed' || correctable))) return undefined;
	if (!optional(isString)(replacedBy) || (replacedBy !== undefined && (!REF.test(replacedBy) || replacedBy === ref))) return undefined;

	const common = { v: 1 as const, ref, spec: { ...spec, answer: answerSpec }, chat, allow, seq, applied, shown, delivery, createdAt, ...defined({ topic, viewOrigin, expiresAt, meta, votes, people, recommended, replacedBy }) };
	switch (status) {
		case 'sending':
			return sent === undefined && answer === undefined && resolved === undefined && votes === undefined && seq === 0 ? { ...common, status } : undefined;
		case 'open':
			return sent !== undefined && answer === undefined && resolved === undefined && delivery.seq === seq ? { ...common, status, sent } : undefined;
		case 'answered':
			return sent !== undefined && answer !== undefined && by !== undefined && answeredAt !== undefined && resolved === undefined && seq >= 1
				? { ...common, status, sent, answer, by, answeredAt, ...defined({ previous }) }
				: undefined;
		case 'closed':
			return (answer !== undefined ? seq >= 1 : delivery.seq === seq) ? { ...common, status, ...defined({ sent, resolved, answer, by, answeredAt, previous }), ...(bindingOwed === true ? { bindingOwed } : {}), ...(correctable === true ? { correctable } : {}), ...(mark !== undefined ? { mark } : {}) } : undefined;
		default:
			return undefined;
	}
}
