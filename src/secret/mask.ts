const MASK = Buffer.from('***');
const SHORTEST_CUT = 6;
const BREAKS = ['\n', '\r\n', '\\n', '\\r\\n'];
const ESCAPES: Record<string, string> = { '"': '\\"', '\\': '\\\\', '/': '\\/', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

type Unit = readonly Buffer[];
type Form = readonly Unit[];

function quoted(char: string): string[] {
	if (/[A-Za-z0-9]/.test(char)) return [];
	if (/[ -~]/.test(char)) return [`\\${char}`, ...(char === "'" ? ["'\\''", `'"'"'`] : [])];
	const bytes = [...Buffer.from(char)];
	const code = char.codePointAt(0) ?? 0;
	return [bytes.map((byte) => `\\${byte.toString(8).padStart(3, '0')}`).join(''), bytes.map((byte) => `\\x${byte.toString(16).padStart(2, '0')}`).join(''), ...(code < 256 ? [`\\x${code.toString(16).padStart(2, '0')}`] : [])];
}

function spellings(char: string): string[] {
	const json = [...Array(char.length).keys()].map((at) => `\\u${char.charCodeAt(at).toString(16).padStart(4, '0')}`).join('');
	const url = Buffer.from(char).toString('hex').replace(/../g, '%$&');
	const upper = (text: string) => text.replace(/[0-9a-f]{2,}/g, (hex) => hex.toUpperCase());
	return [char, json, upper(json), url, upper(url), ...(ESCAPES[char] !== undefined ? [ESCAPES[char]] : []), ...(char === ' ' ? ['+'] : []), ...quoted(char)];
}

const unit = (texts: string[]): Unit => [...new Set(texts)].map((text) => Buffer.from(text));
const plain = (text: string): Form => [...text].map((char) => unit(spellings(char)));
const wrapped = (text: string): Form => [...text].map((char, at) => unit(at === 0 ? spellings(char) : ['', ...BREAKS].flatMap((gap) => spellings(char).map((spelling) => gap + spelling))));

function formsOf(value: string): Form[] {
	const bytes = Buffer.from(value);
	const encoded = [bytes.toString('hex'), bytes.toString('hex').toUpperCase()];
	for (const encoding of ['base64', 'base64url'] as const) {
		encoded.push(bytes.toString(encoding), bytes.toString(encoding).replaceAll('=', ''));
		for (const before of [0, 1, 2]) {
			const cut = Buffer.concat([Buffer.alloc(before), bytes]).toString(encoding).slice(Math.ceil((before * 8) / 6), Math.floor(((before + bytes.length) * 8) / 6));
			if (cut.length >= SHORTEST_CUT) encoded.push(cut);
		}
	}
	return [plain(bytes.toString()), ...[...new Set(encoded)].map(wrapped)];
}

function matchAt(buffer: Buffer, start: number, form: Form): { end?: number; open: boolean } {
	let ends = [start];
	let open = false;
	for (const spelled of form) {
		const next: number[] = [];
		for (const at of ends) {
			for (const bytes of spelled) {
				let same = 0;
				while (same < bytes.length && at + same < buffer.length && buffer[at + same] === bytes[same]) same++;
				if (same === bytes.length) {
					if (!next.includes(at + same)) next.push(at + same);
				} else if (at + same === buffer.length) open = true;
			}
		}
		if (next.length === 0) return { open };
		ends = next;
	}
	return { end: Math.max(...ends), open };
}

type Span = { start: number; end: number };

function merged(spans: Span[]): Span[] {
	const out: Span[] = [];
	for (const span of spans.sort((a, b) => a.start - b.start)) {
		const before = out.at(-1);
		if (before && span.start < before.end) before.end = Math.max(before.end, span.end);
		else out.push({ ...span });
	}
	return out;
}

export function masker(values: string[]): { push(chunk: Buffer): Buffer; end(): Buffer } {
	const startingWith = new Map<number, Form[]>();
	for (const form of values.filter((value) => value !== '').flatMap(formsOf)) {
		for (const byte of new Set(form[0]?.map((bytes) => bytes[0] ?? 0))) startingWith.set(byte, [...(startingWith.get(byte) ?? []), form]);
	}
	let held = Buffer.alloc(0);
	let covered = 0;

	function step(chunk: Buffer, last: boolean): Buffer {
		const buffer = Buffer.concat([held, chunk]);
		const spans: Span[] = covered > 0 ? [{ start: 0, end: covered }] : [];
		let hold = buffer.length;
		for (let at = 0; at < buffer.length; at++) {
			for (const form of startingWith.get(buffer[at] ?? 0) ?? []) {
				const { end, open } = matchAt(buffer, at, form);
				if (end !== undefined) spans.push({ start: at, end });
				if (open && !last) hold = Math.min(hold, at);
			}
		}
		const masked = covered > 0;
		const out: Buffer[] = [];
		let from = 0;
		covered = 0;
		for (const { start, end } of merged(spans)) {
			const continued = masked && start === 0;
			if (start >= hold && !continued) break;
			out.push(buffer.subarray(from, start), ...(continued ? [] : [MASK]));
			from = end;
			if (end > hold) {
				covered = end - hold;
				break;
			}
		}
		if (from < hold) out.push(buffer.subarray(from, hold));
		held = buffer.subarray(hold);
		return Buffer.concat(out);
	}
	return { push: (chunk) => step(chunk, false), end: () => step(Buffer.alloc(0), true) };
}
