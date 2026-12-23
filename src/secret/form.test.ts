import { expect, test } from 'bun:test';
import { pageOf, SPEC } from './fixtures.ts';
import { newForm, openForm, parseSecretSpec } from './form.ts';
import { decode, encode } from './seal.ts';

const VALUE = ' pässwörd "\\ 密码 🔑 ';
const made = () => newForm(SPEC, Date.now());

test('the form opens what the page sealed for it, and two seals of one value differ', async () => {
	const form = await made();
	const page = pageOf(form.r);
	const sealed = await page.sealed({ password: VALUE });
	expect(await openForm(form, sealed)).toEqual({ password: VALUE });
	expect(await page.sealed({ password: VALUE })).not.toBe(sealed);
});

test('a value sealed for a changed form, another id or another key does not open, and neither does a changed byte', async () => {
	const [form, other] = await Promise.all([made(), made()]);
	const change = (part: object) => pageOf(encode(new TextEncoder().encode(JSON.stringify({ ...pageOf(form.r).request, ...part }))));
	const foreign = pageOf(other.r).request;
	for (const part of [{ title: 'Another title' }, { id: foreign.id }, { key: foreign.key }]) expect(await openForm(form, await change(part).sealed({ password: VALUE }))).toBeUndefined();
	const bytes = decode(await pageOf(form.r).sealed({ password: VALUE }));
	bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
	expect(await openForm(form, encode(bytes))).toBeUndefined();
	expect(await openForm(form, 'AAAA')).toBeUndefined();
});

test('values that do not fit the fields are refused', async () => {
	const form = await made();
	const page = pageOf(form.r);
	for (const values of [{}, { password: '' }, { password: 'x'.repeat(4001) }, { password: 'x', extra: 'y' }, { password: 'x', code: 1 }, { password: 'x', code: '' }, { code: '1' }, ['x'], null]) expect(await openForm(form, await page.sealed(values))).toBeUndefined();
	expect(await openForm(form, await page.sealText('no json'))).toBeUndefined();
	expect(await openForm(form, await page.sealed({ password: 'x'.repeat(4000), code: '1' }))).toEqual({ password: 'x'.repeat(4000), code: '1' });
});

test('a field may carry the name of an inherited property', async () => {
	const spec = (optional: boolean) => ({ ...SPEC, fields: [{ name: 'constructor', label: 'Builder', optional }, { name: 'password', label: 'Password' }] });
	const [form, skippable] = await Promise.all([newForm(spec(false), Date.now()), newForm(spec(true), Date.now())]);
	expect(await openForm(form, await pageOf(form.r).sealed({ password: 'x' }))).toBeUndefined();
	expect(await openForm(skippable, await pageOf(skippable.r).sealed({ password: 'x' }))).toEqual({ password: 'x' });
	expect(await openForm(form, await pageOf(form.r).sealed({ password: 'x', constructor: 'y' }))).toEqual({ password: 'x', constructor: 'y' } as never);
});

test('the private key cannot be exported', async () => {
	const { privateKey } = await made();
	await expect(crypto.subtle.exportKey('jwk', privateKey)).rejects.toThrow();
});

test('a spec is trimmed and gets 120 minutes by default', () => {
	const { minutes: _, ...spec } = SPEC;
	expect(parseSecretSpec({ ...spec, title: ' GitHub password ' })).toEqual({ ok: true, spec: SPEC });
	expect(parseSecretSpec({ ...SPEC, minutes: 1440 })).toMatchObject({ ok: true, spec: { minutes: 1440 } });
});

test.each([
	['no object', 'x', '{ title, reason'],
	['no field', { ...SPEC, fields: [] }, 'fields'],
	['five fields', { ...SPEC, fields: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, label: name })) }, 'fields'],
	['two fields of one name', { ...SPEC, fields: [SPEC.fields[0], SPEC.fields[0]] }, 'share a name'],
	['a field name that is a path', { ...SPEC, fields: [{ name: '../x', label: 'x' }] }, 'name of a field'],
	['a field without a label', { ...SPEC, fields: [{ name: 'x', label: ' ' }] }, 'label of field x'],
	['a flag that is a word', { ...SPEC, fields: [{ name: 'x', label: 'x', secret: 'yes' }] }, 'true or false'],
	['an unknown key of a field', { ...SPEC, fields: [{ name: 'x', label: 'x', hidden: true }] }, '"hidden"'],
	['an unknown key', { ...SPEC, url: 'https://example.com' }, '"url"'],
	['a long title', { ...SPEC, title: 'x'.repeat(61) }, 'title'],
	['no reason', { ...SPEC, reason: '' }, 'reason'],
	['more than 24 hours of use', { ...SPEC, minutes: 1441 }, 'minutes'],
	['half a minute', { ...SPEC, minutes: 0.5 }, 'minutes'],
])('a spec with %s is refused with its reason', (_, spec, reason) => {
	expect(parseSecretSpec(spec)).toEqual({ ok: false, reason: expect.stringContaining(reason) as never });
});
