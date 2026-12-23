import { expect, test } from 'bun:test';
import { masker } from './mask.ts';

const VALUE = 'pä"ss wörd+/&密码';

function masked(values: string[], text: string, size: number): string {
	const mask = masker(values);
	const bytes = Buffer.from(text);
	const pieces = Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => mask.push(bytes.subarray(i * size, (i + 1) * size)));
	return Buffer.concat([...pieces, mask.end()]).toString();
}

test.each([
	['the value', VALUE],
	['the value in a JSON string', JSON.stringify(VALUE).slice(1, -1)],
	['its base64', Buffer.from(VALUE).toString('base64')],
	['its base64 without padding', Buffer.from(VALUE).toString('base64').replaceAll('=', '')],
	['its base64url', Buffer.from(VALUE).toString('base64url')],
	['its URL encoding', encodeURIComponent(VALUE)],
	['its URL encoding in small letters', encodeURIComponent(VALUE).toLowerCase()],
	['its URL encoding with the slash kept', encodeURIComponent(VALUE).replaceAll('%2F', '/')],
	['its form encoding', new URLSearchParams({ v: VALUE }).toString().slice(2)],
	['its JSON string in ASCII', 'p\\u00e4\\"ss w\\u00f6rd+/&\\u5bc6\\u7801'],
])('masks %s, however the output is cut', (_, form) => {
	for (const size of [1, 2, 3, 7, 1_000]) expect(masked([VALUE], `a ${form} b ${form}${form}\n`, size)).toBe('a *** b ******\n');
});

test.each([
	["bash -xc ': \"$P\"'", `+ : 'mU7kd'\\''9$xQ "wz\\4/Prü!a'`, "+ : '***'"],
	["bash -xc ': \"$P\"' in the C locale", `+ : $'mU7kd\\'9$xQ "wz\\\\4/Pr\\303\\274!a'`, "+ : $'***'"],
	["dash -c 'export -p'", `export P='mU7kd'"'"'9$xQ "wz\\4/Prü!a'`, "export P='***'"],
	["bash -c 'export -p'", `declare -x P="mU7kd'9\\$xQ \\"wz\\\\4/Prü!a"`, 'declare -x P="***"'],
	["bash -c 'printf %q \"$P\"'", `mU7kd\\'9\\$xQ\\ \\"wz\\\\4/Prü\\!a`, '***'],
	["python3 -c 'print(ascii(p))'", `'mU7kd\\'9$xQ "wz\\\\4/Pr\\xfc!a'`, "'***'"],
	["python3 -c 'print(p.encode())'", `b'mU7kd\\'9$xQ "wz\\\\4/Pr\\xc3\\xbc!a'`, "b'***'"],
	['xxd -p', '6d55376b6427392478512022777a5c342f5072c3bc2161', '***'],
])('masks what %s prints', (_, output, expected) => {
	const secret = 'mU7kd\'9$xQ "wz\\4/Prü!a';
	for (const size of [1, 3, 1_000]) expect(masked([secret], `${output}\n`, size)).toBe(`${expected}\n`);
});

test('masks the whole base64 of a value of any length, with and without its padding', () => {
	for (const value of ['made-up-1', 'made-up-12', '???>>']) {
		for (const text of [Buffer.from(value).toString('base64'), Buffer.from(value).toString('base64').replaceAll('=', '')]) expect(masked([value], `${text}\n`, 5)).toBe('***\n');
	}
});

test.each(['', 'u', 'us', 'user:'])('masks the value inside the base64 of a longer text behind "%s"', (before) => {
	const secret = 'made-up-Value-42';
	const token = Buffer.from(`${before}${secret}\n`).toString('base64');
	for (const size of [1, 5, 1_000]) {
		const out = masked([secret], `Basic ${token}`, size);
		expect(out).toContain('***');
		expect(out.replace('Basic ', '').replace('***', '').length).toBeLessThanOrEqual(Math.ceil((before.length * 4) / 3) + 4);
	}
});

test.each([
	['base64', 76, '\n'],
	['openssl base64', 64, '\n'],
	['a mail', 76, '\r\n'],
	['a JSON string', 64, '\\n'],
])('masks the lines of the base64 that %s breaks', (_, width, gap) => {
	const secret = Array.from({ length: 40 }, (_, i) => `part-${i}`).join('/');
	const lines = (text: string) => (Buffer.from(text).toString('base64').match(new RegExp(`.{1,${width}}`, 'g')) ?? []).join(gap);
	for (const size of [1, 7, 1_000]) {
		expect(masked([secret], `a ${lines(secret)}\nb`, size)).toBe('a ***\nb');
		expect(masked([secret], lines(`user:${secret}`), size)).toMatch(/^.{6,7}\*\*\*.{0,4}$/);
	}
});

test('keeps the line breaks and the text between two values', () => {
	expect(masked(['made-up-1'], 'made-up-1\n\nbWFk\nZS11\nmade-up-1\n', 3)).toBe('***\n\nbWFk\nZS11\n***\n');
});

test('keeps every other byte, invalid UTF-8 and the start of a value included', () => {
	const mask = masker(['secret']);
	const bytes = Buffer.from([0xff, 0xfe, ...Buffer.from(' sec secre se')]);
	expect(Buffer.concat([mask.push(bytes), mask.end()])).toEqual(bytes);
});

test('values that overlap or contain each other share one mask, and those side by side have one each', () => {
	for (const size of [1, 4, 100]) {
		expect(masked(['abcd1', 'd1xyz'], '-abcd1xyz-', size)).toBe('-***-');
		expect(masked(['abc', 'abcdef'], '-abcdef-abcde-', size)).toBe('-***-***de-');
		expect(masked(['abc', 'xyz'], 'abcxyz', size)).toBe('******');
	}
});

test('an empty value masks nothing', () => {
	expect(masked([''], 'plain', 2)).toBe('plain');
});
