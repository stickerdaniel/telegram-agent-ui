const MASK = Buffer.from('***');
const SHORTEST_CUT = 6;

function formsOf(value: string): Buffer[] {
	const bytes = Buffer.from(value);
	const text = bytes.toString();
	const url = encodeURIComponent(text);
	const strict = url.replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
	const forms = [text, JSON.stringify(text).slice(1, -1), url, strict, new URLSearchParams([['', text]]).toString().slice(1)];
	for (const encoding of ['base64', 'base64url'] as const) {
		forms.push(bytes.toString(encoding), bytes.toString(encoding).replaceAll('=', ''));
		for (const before of [0, 1, 2]) {
			const cut = Buffer.concat([Buffer.alloc(before), bytes]).toString(encoding).slice(Math.ceil((before * 8) / 6), Math.floor(((before + bytes.length) * 8) / 6));
			if (cut.length >= SHORTEST_CUT) forms.push(cut);
		}
	}
	return [...new Set(forms)].map((form) => Buffer.from(form));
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
	const needles = values.filter((value) => value !== '').flatMap(formsOf);
	const longest = Math.max(0, ...needles.map((needle) => needle.length));
	let held = Buffer.alloc(0);
	let covered = 0;

	function holdPoint(buffer: Buffer): number {
		for (let at = Math.max(0, buffer.length + 1 - longest); at < buffer.length; at++) {
			const rest = buffer.length - at;
			if (needles.some((needle) => needle.length > rest && needle[0] === buffer[at] && buffer.compare(needle, 0, rest, at) === 0)) return at;
		}
		return buffer.length;
	}

	function step(chunk: Buffer, last: boolean): Buffer {
		const buffer = Buffer.concat([held, chunk]);
		const spans: Span[] = covered > 0 ? [{ start: 0, end: covered }] : [];
		for (const needle of needles) for (let at = buffer.indexOf(needle); at !== -1; at = buffer.indexOf(needle, at + 1)) spans.push({ start: at, end: at + needle.length });
		const hold = last ? buffer.length : holdPoint(buffer);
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
