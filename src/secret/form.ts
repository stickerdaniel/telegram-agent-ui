import { arrayOf, isBool, isInt, isRecord, isString, optional } from '../core/check.ts';
import { encode, newKeys, open, sha256, utf8, VALUE_LENGTH } from './seal.ts';

export type SecretField = { name: string; label: string; secret?: boolean; optional?: boolean; numeric?: boolean };
export type SecretSpec = { title: string; reason: string; asker?: string; fields: SecretField[]; minutes: number };
export type SecretValues = Record<string, string>;

export const FORM_LIFE = 24 * 3600;
export const MINUTES = { default: 120, most: 1440 } as const;
const TEXT = { title: 60, reason: 160, asker: 60, label: 60 } as const;
const FIELDS = 4;
const NAME = /^[a-z][a-z0-9_]{0,31}$/;

const isText = (most: number) => (value: unknown): value is string => isString(value) && value.trim() !== '' && value.trim().length <= most;
const strange = (value: Record<string, unknown>, known: readonly string[]) => Object.keys(value).find((key) => !known.includes(key));

function fieldIssue(value: unknown): string | undefined {
	if (!isRecord(value)) return 'a field is { name, label, secret?, optional?, numeric? }';
	const { name, label, secret, optional: skippable, numeric } = value;
	const unknown = strange(value, ['name', 'label', 'secret', 'optional', 'numeric']);
	if (unknown !== undefined) return `a field has no "${unknown}"`;
	if (!isString(name) || !NAME.test(name)) return 'the name of a field has 1 to 32 characters of [a-z0-9_] and starts with a letter';
	if (!isText(TEXT.label)(label)) return `the label of field ${name} has 1 to ${TEXT.label} characters`;
	if (![secret, skippable, numeric].every(optional(isBool))) return `secret, optional and numeric of field ${name} are true or false`;
	return undefined;
}

const isField = (value: unknown): value is SecretField => fieldIssue(value) === undefined;

export function parseSecretSpec(value: unknown): { ok: true; spec: SecretSpec } | { ok: false; reason: string } {
	const refuse = (reason: string) => ({ ok: false as const, reason });
	if (!isRecord(value)) return refuse('the spec is { title, reason, asker?, fields, minutes? }');
	const { title, reason, asker, fields, minutes = MINUTES.default } = value;
	const unknown = strange(value, ['title', 'reason', 'asker', 'fields', 'minutes']);
	if (unknown !== undefined) return refuse(`the spec has no "${unknown}"`);
	if (!isText(TEXT.title)(title)) return refuse(`title has 1 to ${TEXT.title} characters`);
	if (!isText(TEXT.reason)(reason)) return refuse(`reason has 1 to ${TEXT.reason} characters`);
	if (!optional(isText(TEXT.asker))(asker)) return refuse(`asker has 1 to ${TEXT.asker} characters`);
	if (!Array.isArray(fields) || fields.length < 1 || fields.length > FIELDS) return refuse(`fields is a list of 1 to ${FIELDS}`);
	if (!arrayOf(isField)(fields)) return refuse(fields.map(fieldIssue).find((issue) => issue !== undefined) ?? 'a field breaks its type');
	if (new Set(fields.map((field) => field.name)).size < fields.length) return refuse('two fields share a name');
	if (!isInt(minutes) || minutes < 1 || minutes > MINUTES.most) return refuse(`minutes is an integer from 1 to ${MINUTES.most}`);
	return { ok: true, spec: { title: title.trim(), reason: reason.trim(), ...(asker !== undefined ? { asker: asker.trim() } : {}), fields: fields.map((field) => ({ ...field, label: field.label.trim() })), minutes } };
}

export type SecretForm = { token: string; privateKey: CryptoKey; id: string; exp: number; r: string; digest: string; fields: SecretField[] };

export async function newForm(spec: SecretSpec, now: number, life = FORM_LIFE): Promise<SecretForm> {
	const token = crypto.getRandomValues(new Uint8Array(32));
	const { privateKey, key } = await newKeys();
	const id = await sha256(token);
	const exp = Math.floor(now / 1000) + life;
	const r = encode(utf8(JSON.stringify({ id, exp, key, ...spec })));
	return { token: encode(token), privateKey, id, exp, r, digest: await sha256(utf8(r)), fields: spec.fields };
}

const isValue = (value: unknown): value is string => isString(value) && value.length >= 1 && value.length <= VALUE_LENGTH;

export async function openForm(form: SecretForm, sealed: string): Promise<SecretValues | undefined> {
	let given: unknown;
	try {
		given = JSON.parse(await open(form.privateKey, form, sealed));
	} catch {
		return undefined;
	}
	if (!isRecord(given)) return undefined;
	const values: [string, string][] = [];
	for (const { name, optional: skippable } of form.fields) {
		const value = Object.hasOwn(given, name) ? given[name] : undefined;
		if (isValue(value)) values.push([name, value]);
		else if (!skippable) return undefined;
	}
	return Object.keys(given).length === values.length ? Object.fromEntries(values) : undefined;
}
