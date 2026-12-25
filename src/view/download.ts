import { isMediaType, type MediaType, sniff, VIEW_LIMITS } from './stored.ts';

export type Fetch = (request: Request, init: { signal: AbortSignal }) => Promise<Response>;
export type Download = { address: string } & ({ kind: 'media'; type: MediaType; bytes: Uint8Array } | { kind: 'link' } | { kind: 'failed'; reason: string });

const DEADLINE = 30_000;
const PARALLEL = 4;
const REDIRECTS = 10;
const SIGNATURE = 12;

async function answerOf(address: string, send: Fetch, signal: AbortSignal): Promise<Response> {
	let url = new URL(address);
	for (let hop = 0; hop <= REDIRECTS; hop++) {
		if (url.protocol !== 'https:') throw new Error(`it redirects to ${url.protocol}, and a view copies from https: alone`);
		if (url.username !== '' || url.password !== '') throw new Error('it holds a login, and a view sends none');
		const response = await send(new Request(url.href, { redirect: 'manual', credentials: 'omit' }), { signal });
		const location = response.status >= 300 && response.status < 400 ? response.headers.get('Location') : null;
		if (location === null) return response;
		await response.body?.cancel();
		url = new URL(location, url);
	}
	throw new Error(`it redirects more than ${REDIRECTS} times`);
}

async function read(response: Response): Promise<{ bytes: Uint8Array; whole: boolean }> {
	const limit = Number(response.headers.get('Content-Length')) > VIEW_LIMITS.valueBytes ? SIGNATURE : VIEW_LIMITS.valueBytes;
	const chunks: Uint8Array[] = [];
	let size = 0;
	const reader = response.body?.getReader();
	while (reader && size <= limit) {
		const { done, value } = await reader.read();
		if (done) return { bytes: Buffer.concat(chunks), whole: true };
		chunks.push(value);
		size += value.length;
	}
	await reader?.cancel();
	return { bytes: Buffer.concat(chunks), whole: false };
}

async function download(address: string, send: Fetch): Promise<Download> {
	const signal = AbortSignal.timeout(DEADLINE);
	const failed = (reason: string): Download => ({ address, kind: 'failed', reason });
	try {
		const response = await answerOf(address, send, signal);
		if (!response.ok) {
			await response.body?.cancel();
			return failed(`it answers HTTP ${response.status}`);
		}
		const { bytes, whole } = await read(response);
		const type = sniff(bytes);
		if (type !== undefined) return whole ? { address, kind: 'media', type, bytes } : { address, kind: 'link' };
		const declared = (response.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
		return /^(?:image|video)\//.test(declared) && !isMediaType(declared) ? { address, kind: 'link' } : failed(`it answers ${declared || 'no type'} and holds no image or video`);
	} catch (error) {
		if (signal.aborted) return failed(`it did not load within ${DEADLINE / 1000} s`);
		if (!(error instanceof Error)) return failed(String(error));
		return failed((error.cause instanceof Error && error.cause.message) || error.message);
	}
}

export async function downloadAll(addresses: readonly string[], send: Fetch = fetch): Promise<Download[]> {
	const downloads: Download[] = [];
	const queue = addresses.entries();
	const worker = async () => {
		for (const [index, address] of queue) downloads[index] = await download(address, send);
	};
	await Promise.all(Array.from({ length: PARALLEL }, worker));
	return downloads;
}
