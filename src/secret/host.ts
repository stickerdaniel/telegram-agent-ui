import { isInt, isRecord, isString } from '../core/check.ts';
import { readCapped } from '../view/http.ts';
import type { PageFile } from './page.ts';
import type { RelayAnswer } from './relay.ts';
import { decode, sha256 } from './seal.ts';

export type SecretRelays = (id: string, request: Request) => Promise<Response>;

export const SECRET_FORMAT = 'secret';
export const HOLD_PROTOCOL = 'telegram-agent-ui.secret';

const SUBMISSION_LIMIT = 64 * 1024;
const REGISTRATION_LIMIT = 1024;
const HASH = /^[\w-]{43}$/;
const SID = /^[\w-]{22}$/;
const SEALED = /^[\w-]+$/;
const TELEGRAM_WEB = 'https://web.telegram.org';
export const SECRET_POLICY = `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${TELEGRAM_WEB}`;

const guarded = (body: string, status: number, type: string) => new Response(body, { status, headers: { 'Content-Type': type, 'Content-Security-Policy': SECRET_POLICY, 'Cache-Control': 'no-store' } });
const json = (value: unknown, status = 200) => guarded(JSON.stringify(value), status, 'application/json; charset=utf-8');
const refuse = (status: number, reason: string) => json({ error: reason }, status);
const answer = (value: RelayAnswer, status = 200) => json(value, status);

function fieldsOf(bytes: Uint8Array): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
		return isRecord(value) ? value : {};
	} catch {
		return {};
	}
}

const matches = (value: unknown, pattern: RegExp): value is string => isString(value) && pattern.test(value);

export function secretHost(options: { relay: SecretRelays; files: ReadonlyMap<string, PageFile>; uploader: (request: Request) => Promise<boolean>; launched: (initData: string) => Promise<boolean> }): (request: Request, url: URL) => Promise<Response> {
	const { relay, files, uploader, launched } = options;
	const ask = async (id: string, path: string, body: unknown) => {
		const response = await relay(id, new Request(`https://relay${path}`, { method: 'POST', body: JSON.stringify(body) }));
		return json(await response.json(), response.status);
	};

	async function register(request: Request): Promise<Response> {
		if (!(await uploader(request))) return refuse(401, 'Authorization is Bearer <upload key>');
		const bytes = await readCapped(request, REGISTRATION_LIMIT);
		const { id, exp, digest } = bytes ? fieldsOf(bytes) : {};
		if (!matches(id, HASH) || !matches(digest, HASH) || !isInt(exp)) return refuse(400, 'the body is { id, exp, digest }');
		return ask(id, '/open', { exp, digest });
	}

	async function hold(request: Request): Promise<Response> {
		const [protocol, token, ...rest] = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((part) => part.trim());
		if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' || protocol !== HOLD_PROTOCOL || !matches(token, HASH) || rest.length > 0) return refuse(401, `a holder offers the protocols ${HOLD_PROTOCOL} and its token`);
		const response = await relay(await sha256(decode(token)), new Request('https://relay/hold', { headers: { Upgrade: 'websocket' } }));
		if (response.status !== 101) return refuse(response.status, 'no form is registered for this token');
		const upgrade: ResponseInit & { webSocket: unknown } = { status: 101, webSocket: 'webSocket' in response ? response.webSocket : undefined, headers: { 'Sec-WebSocket-Protocol': HOLD_PROTOCOL } };
		return new Response(null, upgrade);
	}

	async function fromPage(request: Request, path: '/state' | '/submit'): Promise<Response> {
		const bytes = await readCapped(request, SUBMISSION_LIMIT);
		if (!bytes) return answer({ state: 'large' }, 413);
		const { id, digest, initData, sid, sealed } = fieldsOf(bytes);
		if (!isString(initData) || !(await launched(initData)) || !matches(id, HASH) || !matches(digest, HASH)) return answer({ state: 'denied' }, 403);
		if (path === '/state') return ask(id, path, { digest });
		return matches(sid, SID) && matches(sealed, SEALED) ? ask(id, path, { digest, sid, sealed }) : answer({ state: 'denied' }, 403);
	}

	return async (request, url) => {
		const path = url.pathname.slice('/secret'.length);
		const origin = request.headers.get('Origin');
		const { method } = request;
		if ((method !== 'GET' || path === '/hold') && origin !== null && origin !== url.origin) return refuse(403, 'a request from another origin is refused');
		if (method === 'POST' && (path === '/state' || path === '/submit')) return origin === null ? refuse(403, 'a request without an origin is refused') : fromPage(request, path);
		if (method === 'POST' && path === '/open') return register(request);
		if (method === 'GET' && path === '/hold') return hold(request);
		const file = method === 'GET' ? files.get(path) : undefined;
		return file ? guarded(file.body, 200, file.type) : refuse(404, 'no such route');
	};
}
