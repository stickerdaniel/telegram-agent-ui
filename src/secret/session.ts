export const SESSION_SCRIPT = String.raw`
import { decode, encode, seal, sha256, utf8 } from './seal.js';

const RETRY = 3000;
const CHECK = 5000;
const ANSWER = 20000;
const FINAL = ['done', 'used', 'expired', 'denied', 'outside'];

export const isFinal = (view) => FINAL.includes(view.name);

function requestOf(r) {
	try {
		return JSON.parse(new TextDecoder().decode(decode(r)));
	} catch {
		return undefined;
	}
}

export function openSession(location, show) {
	const r = new URLSearchParams(location.search).get('r') ?? '';
	const initData = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData') ?? '';
	const request = requestOf(r);
	let view = { name: 'loading' };
	let confirmed = false;
	let attempt;
	let unanswered = false;
	let retry;

	const to = (next) => {
		view = next;
		if (next.name === 'open') confirmed = true;
		show(next, confirmed ? request : undefined);
	};
	const left = () => Math.max(0, request.exp * 1000 - Date.now());

	async function post(path, body) {
		try {
			const response = await fetch('/secret' + path, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: request.id, digest: await sha256(utf8(r)), initData, ...body }),
				signal: AbortSignal.timeout(ANSWER),
			});
			const answer = await response.json();
			return answer.state ? answer : undefined;
		} catch {
			return undefined;
		}
	}

	function viewOf(answer) {
		const over = left() === 0;
		if (!answer) return over ? { name: 'expired', unanswered } : { name: 'error', reason: 'network' };
		switch (answer.state) {
			case 'received':
				return { name: 'done' };
			case 'used':
				return { name: 'used', at: answer.at };
			case 'expired':
				return { name: 'expired', unanswered };
			case 'denied':
				return over ? { name: 'expired', unanswered } : { name: 'denied' };
			case 'busy':
			case 'large':
				return { name: 'error', reason: answer.state };
			case 'failed':
				return { name: 'error', reason: 'rejected' };
			default:
				return { name: answer.state };
		}
	}

	async function check() {
		const next = viewOf(await post('/state'));
		to(next);
		if (confirmed) watchExpiry();
		else if (!isFinal(next)) setTimeout(check, CHECK);
	}

	function watchExpiry() {
		setTimeout(async () => {
			if (view.name !== 'sending' && view.name !== 'unknown' && !isFinal(view)) {
				const before = view;
				const next = viewOf(await post('/state'));
				if (view === before && isFinal(next)) to(next);
			}
			if (!isFinal(view)) watchExpiry();
		}, left() > 0 ? left() + 500 : CHECK);
	}

	async function deliver(current) {
		const answer = await post('/submit', current);
		if (attempt !== current) return;
		if (!answer || answer.state === 'unknown') unanswered = true;
		if (unanswered && (answer ? answer.state === 'unknown' || answer.state === 'offline' : left() > 0)) {
			to({ name: 'unknown' });
			retry = setTimeout(() => deliver(current), RETRY);
			return;
		}
		if (answer?.state === 'failed') {
			attempt = undefined;
			unanswered = false;
		}
		to(viewOf(answer));
	}

	show(view, undefined);
	if (!initData) to({ name: 'outside' });
	else if (!request) to({ name: 'denied' });
	else void check();

	return {
		left,
		edited() {
			clearTimeout(retry);
			attempt = undefined;
			if (view.name === 'unknown') to({ name: 'open' });
		},
		async submit(values) {
			if (!confirmed || view.name === 'sending' || isFinal(view)) return;
			clearTimeout(retry);
			to({ name: 'sending' });
			try {
				attempt ??= { sid: encode(crypto.getRandomValues(new Uint8Array(16))), sealed: await seal({ r, id: request.id, key: request.key }, JSON.stringify(values)) };
			} catch {
				return to({ name: 'denied' });
			}
			await deliver(attempt);
		},
	};
}
`;
