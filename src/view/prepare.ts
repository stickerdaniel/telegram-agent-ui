import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, resolve } from 'node:path';
import { isBool, isRecord, isString, optional } from '../core/check.ts';
import type { PreparedView, Publishable, StoredContent, StoredView, TabRole } from '../core/types.ts';
import { FileRefused, type FileRefusal, openPublishable, typeOf } from '../files/roots.ts';
import { downloadAll, type Fetch } from './download.ts';
import { type Attribute, htmlAttributes, type ImageRef, markdownImages } from './images.ts';
import { imageSize, orderIssue } from './sizes.ts';
import { isMediaType, type MediaEntry, type MediaType, mediaIssue, rolesIssue, sniff, VIEW_LIMITS, viewIssue } from './stored.ts';

export type ViewInput = { title?: string; tabs: TabInput[] };
export type TabInput = { label: string; content: ContentInput; role?: TabRole; recommended?: boolean };
export type ContentInput =
	| { markdown: string; base?: string }
	| { diff: string }
	| { page: string; base?: string }
	| { gallery: { path: string; caption?: string }[] }
	| { file: string };

export type Prepared = { kind: 'ok'; prepared: PreparedView; files: { path: string; bytes: number }[] } | FileRefusal;

const refused = (reason: string): FileRefusal => ({ kind: 'refused', code: 'shape', reason });

const KINDS: Record<string, 'markdown' | 'diff' | 'page'> = { '.md': 'markdown', '.diff': 'diff', '.patch': 'diff', '.html': 'page' };

const SOURCES = new Set(['src', 'poster']);
const isShown = ({ element, container }: Attribute) => element === 'img' || element === 'video' || (element === 'source' && (container === 'video' || container === 'picture'));
const SOURCE_SET = 'srcset';
const HEAD_CHARS = 1 << 18;
const ADDRESSES = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data']);
const HANDLER = /^on[a-z]+$/;

const isLocal = (ref: string) => ref !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith('//') && !ref.startsWith('#');
const isRemote = (ref: string) => /^https:\/\//i.test(ref);
const addressOf = (ref: string) => ref.split('#')[0] ?? ref;
const isCode = (ref: string) => /^[\0-\x20]*javascript:/i.test(ref.replace(/[\t\n\r]/g, ''));

function pathOf(ref: string): string {
	const bare = ref.split(/[?#]/)[0] ?? ref;
	try {
		return decodeURI(bare);
	} catch {
		return bare;
	}
}

function inputIssue(value: unknown): string | undefined {
	if (!isRecord(value) || Object.keys(value).some((key) => key !== 'title' && key !== 'tabs')) return 'a view is { title?, tabs }';
	if (value.title !== undefined && !isString(value.title)) return 'title is text';
	const { tabs } = value;
	if (!Array.isArray(tabs) || tabs.length < 1) return 'a view has 1 tab or more';
	const labels = new Set<string>();
	const checked: { label: string; role?: unknown; recommended?: unknown }[] = [];
	for (const tab of tabs) {
		if (!isRecord(tab) || Object.keys(tab).some((key) => key !== 'label' && key !== 'content' && key !== 'role' && key !== 'recommended') || !isString(tab.label)) return 'a tab is { label, content, role?, recommended? }';
		if (!optional(isBool)(tab.recommended)) return `tab "${tab.label}": recommended is true or false`;
		if (tab.label.length < 1) return 'a tab label has 1 character or more';
		if (labels.has(tab.label)) return `the tab label "${tab.label}" is used twice`;
		labels.add(tab.label);
		checked.push({ label: tab.label, role: tab.role, recommended: tab.recommended });
		const issue = contentIssue(tab.content);
		if (issue) return `tab "${tab.label}": ${issue}`;
	}
	return rolesIssue(checked);
}

function contentIssue(content: unknown): string | undefined {
	if (!isRecord(content)) return 'a content is one of markdown, diff, page, gallery and file';
	const keys = Object.keys(content);
	const only = (...allowed: string[]) => keys.every((key) => allowed.includes(key));
	const base = content.base === undefined || isString(content.base);
	if ('markdown' in content) return isString(content.markdown) && base && only('markdown', 'base') ? undefined : 'markdown is { markdown, base? } of text';
	if ('page' in content) return isString(content.page) && base && only('page', 'base') ? undefined : 'page is { page, base? } of text';
	if ('diff' in content) return isString(content.diff) && only('diff') ? undefined : 'diff is { diff } of text';
	if ('file' in content) return isString(content.file) && only('file') ? undefined : 'file is { file } with a path';
	if (!('gallery' in content) || !only('gallery') || !Array.isArray(content.gallery) || content.gallery.length === 0) return 'a content is one of markdown, diff, page, gallery and file';
	const item = (entry: unknown) => isRecord(entry) && isString(entry.path) && (entry.caption === undefined || isString(entry.caption)) && Object.keys(entry).every((key) => key === 'path' || key === 'caption');
	return content.gallery.every(item) ? undefined : 'a gallery is a list of { path, caption? }';
}

export async function prepareView(input: ViewInput, options: { roots: string[]; raw?: boolean; script?: boolean; fetch?: Fetch }): Promise<Prepared> {
	const issue = inputIssue(input);
	if (issue !== undefined) return refused(issue);
	const cwd = process.cwd();
	const at = { roots: options.roots, cwd, home: homedir() };
	const opened: Publishable[] = [];
	const files: { path: string; bytes: number }[] = [];
	const media: { type: MediaType; bytes: Uint8Array }[] = [];
	const indexes = new Map<string, number>();
	const downloaded = new Set<string>();

	async function read(path: string, limit: number): Promise<{ file: Publishable; bytes: Uint8Array } | FileRefusal> {
		const got = await openPublishable([path], at);
		if (got.kind === 'refused') return got;
		const [file] = got.files;
		if (!file) return refused(`cannot open ${path}`);
		opened.push(file);
		if (file.size > limit) return refused(`${path} has ${file.size} bytes, more than ${limit}`);
		try {
			return { file, bytes: await file.bytes() };
		} catch (error) {
			if (error instanceof FileRefused) return error.refusal;
			return refused(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async function readText(path: string): Promise<{ text: string } | FileRefusal> {
		const got = await read(path, VIEW_LIMITS.valueBytes);
		if ('kind' in got) return got;
		files.push({ path: got.file.path, bytes: got.bytes.length });
		try {
			return { text: new TextDecoder('utf-8', { fatal: true }).decode(got.bytes) };
		} catch {
			return refused(`${path} is no UTF-8 text`);
		}
	}

	function keep(type: MediaType, bytes: Uint8Array, path: string): number | FileRefusal {
		if (media.length >= VIEW_LIMITS.media) return refused(`a view has at most ${VIEW_LIMITS.media} media`);
		media.push({ type, bytes });
		files.push({ path, bytes: bytes.length });
		indexes.set(path, media.length - 1);
		return media.length - 1;
	}

	async function mediaOf(path: string): Promise<number | FileRefusal> {
		const known = indexes.get(path);
		if (known !== undefined) return known;
		const got = await read(path, VIEW_LIMITS.valueBytes);
		if ('kind' in got) return got;
		const type = typeOf(path);
		if (!isMediaType(type)) return refused(`${path} is no png, jpg, jpeg, webp, gif or mp4 file`);
		const real = indexes.get(got.file.path);
		if (real !== undefined) {
			indexes.set(path, real);
			return real;
		}
		if (sniff(got.bytes) !== type) return refused(`${path} holds no ${type}`);
		const index = keep(type, got.bytes, got.file.path);
		if (typeof index === 'number') indexes.set(path, index);
		return index;
	}

	async function copyRemote(refs: readonly string[], label: string): Promise<FileRefusal | undefined> {
		const addresses = [...new Set(refs.filter(isRemote).map(addressOf))].filter((address) => !downloaded.has(address));
		for (const download of await downloadAll(addresses, options.fetch)) {
			downloaded.add(download.address);
			if (download.kind === 'failed') return refused(`tab "${label}": ${download.address} does not load: ${download.reason}. Fix the address, or save the file next to the page and name that file`);
			const kept = download.kind === 'media' ? keep(download.type, download.bytes, download.address) : undefined;
			if (typeof kept === 'object') return kept;
		}
		return undefined;
	}

	const indexOf = async (ref: string, base: string) => (isLocal(ref) ? mediaOf(resolve(base, pathOf(ref))) : isRemote(ref) ? indexes.get(addressOf(ref)) : undefined);

	async function resolveImages(text: string, base: string, label: string, refs: readonly ImageRef[]): Promise<{ text: string } | FileRefusal> {
		const lost = await copyRemote(refs.map(({ ref }) => ref), label);
		if (lost) return lost;
		let out = '';
		let last = 0;
		for (const { start, end, ref, scripted } of refs) {
			if (scripted && !existsSync(resolve(base, pathOf(ref)))) continue;
			const index = await indexOf(ref, base);
			if (index === undefined) continue;
			if (typeof index !== 'number') return index;
			const quote = /["']/.exec(text.charAt(start))?.[0] ?? '';
			const before = text.slice(last, start);
			out += `${quote ? before : before.trimEnd()}${quote}media:${index}${quote}`;
			last = end;
		}
		return { text: out + text.slice(last) };
	}

	async function markdownOf(text: string, base: string, label: string): Promise<StoredContent | FileRefusal> {
		const map = new Map<string, number>();
		const refs = markdownImages(text);
		const lost = await copyRemote(refs, label);
		if (lost) return lost;
		for (const ref of refs) {
			const index = await indexOf(ref, base);
			if (index === undefined) continue;
			if (typeof index !== 'number') return index;
			if (!media[index]?.type.startsWith('image/')) return refused(`the Markdown image ${ref} is a video: a Markdown tab shows png, jpg, jpeg, webp and gif images`);
			map.set(ref, index);
		}
		const issue = disordered(label, refs.map((ref) => media[map.get(ref) ?? -1]?.bytes));
		if (issue) return issue;
		return map.size > 0 ? { markdown: text, media: Object.fromEntries(map) } : { markdown: text };
	}

	async function pageOf(text: string, base: string, label: string): Promise<{ text: string } | FileRefusal> {
		const attributes = htmlAttributes(text);
		if (!options.script) {
			const code = /<script/i.test(text) ? '<script' : attributes.find(({ name, value }) => HANDLER.test(name) || (ADDRESSES.has(name) && isCode(value)));
			if (code !== undefined) return refused(`tab "${label}": a page runs no ${code === '<script' ? code : `${code.name}="${code.value}"`} without --script`);
		}
		for (const { name, value } of attributes.filter((attribute) => attribute.name === SOURCE_SET && !attribute.scripted)) {
			const candidates = value.split(',').map((candidate) => candidate.trim().split(/\s+/)[0] ?? '');
			if (candidates.some(isLocal)) return refused(`tab "${label}": a page names its images in src or poster, and srcset="${value}" names local files`);
		}
		const refs = attributes
			.filter((attribute) => SOURCES.has(attribute.name) && (!isRemote(attribute.value.trim()) || (isShown(attribute) && !attribute.scripted)))
			.map(({ start, end, value, scripted }) => ({ start, end, ref: value.trim(), scripted }));
		const resolved = await resolveImages(text, base, label, refs);
		return 'kind' in resolved ? resolved : (disordered(label, shownIn(resolved.text)) ?? resolved);
	}

	const shownIn = (page: string) =>
		htmlAttributes(page)
			.filter(({ element, name, scripted }) => element === 'img' && name === 'src' && !scripted)
			.map(({ value }) => {
				const [, index, data] = /^\s*(?:media:(\d+)$|data:image\/[^,]*;base64,(.*))/is.exec(value) ?? [];
				return data === undefined ? media[Number(index)]?.bytes : Buffer.from(data.slice(0, HEAD_CHARS), 'base64');
			});

	function disordered(label: string, shown: readonly (Uint8Array | undefined)[]): FileRefusal | undefined {
		const order = orderIssue(shown.flatMap((bytes) => (bytes && imageSize(bytes)) ?? []));
		return order === undefined ? undefined : refused(`tab "${label}": ${order}`);
	}

	const pageContent = (page: string): StoredContent => ({ page, ...(options.raw ? { raw: true } : {}), ...(options.script ? { script: true } : {}) });

	async function contentOf(tab: TabInput): Promise<StoredContent | FileRefusal> {
		const { content, label } = tab;
		if ('file' in content) {
			const got = await readText(content.file);
			if ('kind' in got) return got;
			const kind = KINDS[extname(content.file).toLowerCase()];
			if (kind === undefined) return refused(`tab "${label}": ${content.file} ends in none of .md, .diff, .patch and .html`);
			const base = dirname(resolve(cwd, content.file));
			if (kind === 'diff') return { diff: got.text };
			if (kind === 'markdown') return markdownOf(got.text, base, label);
			const resolved = await pageOf(got.text, base, label);
			return 'kind' in resolved ? resolved : pageContent(resolved.text);
		}
		if ('markdown' in content) return markdownOf(content.markdown, resolve(cwd, content.base ?? '.'), label);
		if ('page' in content) {
			const resolved = await pageOf(content.page, resolve(cwd, content.base ?? '.'), label);
			return 'kind' in resolved ? resolved : pageContent(resolved.text);
		}
		if ('diff' in content) return { diff: content.diff };
		const gallery: { media: number; type: string; caption?: string }[] = [];
		for (const item of content.gallery) {
			const index = await mediaOf(resolve(cwd, item.path));
			if (typeof index !== 'number') return index;
			gallery.push({ media: index, type: media[index]?.type ?? '', ...(item.caption !== undefined ? { caption: item.caption } : {}) });
		}
		return disordered(label, gallery.map((item) => media[item.media]?.bytes)) ?? { gallery };
	}

	try {
		const tabs: StoredView['tabs'] = [];
		for (const tab of input.tabs) {
			const content = await contentOf(tab);
			if ('kind' in content) return content;
			tabs.push({ label: tab.label, content, ...(tab.role !== undefined ? { role: tab.role } : {}), ...(tab.recommended ? { recommended: true } : {}) });
		}
		const view: StoredView = { v: 1, ...(input.title !== undefined ? { title: input.title } : {}), tabs };
		const entries: MediaEntry[] = media.map(({ type, bytes }) => ({ type, size: bytes.length }));
		const problem = mediaIssue(entries) ?? viewIssue(view, entries);
		if (problem !== undefined) return refused(problem);
		return { kind: 'ok', prepared: { view, media }, files };
	} finally {
		await Promise.allSettled(opened.map((file) => file.close()));
	}
}
