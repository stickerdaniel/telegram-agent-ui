import { isRecord } from './check.ts';
import type { Body, ChoiceBinding } from './types.ts';

const ordered = (_key: string, value: unknown) => (isRecord(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value);

export async function askedOf(body: Body, options: ChoiceBinding['options'] | undefined): Promise<string> {
	const text = new TextEncoder().encode(JSON.stringify([body, options], ordered));
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', text));
	return [...digest.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
