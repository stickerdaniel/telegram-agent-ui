import { isRecord, isString, isInt, optional } from '../core/check.ts';
import type { Failure, Result } from '../commands/result.ts';
import { parseSecretSpec, type SecretSpec } from './form.ts';

export type HoldJob = { spec: SecretSpec; topic?: number; replyTo?: number; onReceived?: string };
export const TAKEN = 'taken';

export function parseJob(line: string): HoldJob | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (!isRecord(value) || !optional(isInt)(value.topic) || !optional(isInt)(value.replyTo) || !optional(isString)(value.onReceived)) return undefined;
	const parsed = parseSecretSpec(value.spec);
	const { topic, replyTo, onReceived } = value;
	return parsed.ok ? { spec: parsed.spec, ...(topic !== undefined ? { topic } : {}), ...(replyTo !== undefined ? { replyTo } : {}), ...(onReceived !== undefined ? { onReceived } : {}) } : undefined;
}

const isFailure = (value: unknown): value is Failure => isRecord(value) && isString(value.error) && isString(value.message);

export function parseResult(line: string): Result | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (!isRecord(value)) return undefined;
	if (value.ok === true && isRecord(value.output)) return { ok: true, output: value.output };
	return value.ok === false && isFailure(value.failure) ? { ok: false, failure: value.failure } : undefined;
}
