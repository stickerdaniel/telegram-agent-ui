import { isRecord, isString } from '../core/check.ts';
import { deferred } from './deferred.ts';
import { openForm, type SecretForm, type SecretValues } from './form.ts';
import { HOLD_PROTOCOL } from './host.ts';

export const LINK = { connect: 15_000, confirm: 5_000, pause: 1_000, longestPause: 30_000, ping: 10_000, silent: 25_000 };

export type Ending = { status: 'received'; values: SecretValues; at: number } | { status: 'expired' | 'cancelled' } | { status: 'failed'; reason: string };

export async function registerForm(form: SecretForm, host: { origin: string; uploadKey: string }): Promise<string | undefined> {
	const { id, exp, digest } = form;
	try {
		const response = await fetch(`${host.origin}/secret/open`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${host.uploadKey}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ id, exp, digest }),
			signal: AbortSignal.timeout(LINK.connect),
		});
		await response.body?.cancel();
		return response.ok ? undefined : `the view host refused the form with HTTP ${response.status}`;
	} catch {
		return 'the view host gave no answer about the form';
	}
}

function frameOf(data: unknown): { type: 'submission'; sid: string; sealed: string } | { type: 'confirmed' } | undefined {
	let frame: unknown;
	try {
		frame = JSON.parse(String(data));
	} catch {
		return undefined;
	}
	if (!isRecord(frame)) return undefined;
	if (frame.type === 'confirmed') return { type: 'confirmed' };
	return frame.type === 'submission' && isString(frame.sid) && isString(frame.sealed) ? { type: 'submission', sid: frame.sid, sealed: frame.sealed } : undefined;
}

export type SecretLink = { connected: Promise<undefined>; ending: Promise<Ending>; cancel(): void };

export function openLink(form: SecretForm, origin: string): SecretLink {
	const connected = deferred<undefined>();
	const ending = deferred<Ending>();
	const url = `${origin.replace(/^http/, 'ws')}/secret/hold`;
	const started = Date.now();
	let socket: WebSocket | undefined;
	let reached = false;
	let pause = LINK.pause;
	let heard = started;
	let pinged = started;
	let taken: { sid: string; ending: Ending } | undefined;
	let over = false;

	const expired = () => Date.now() >= form.exp * 1000;
	const drop = () => {
		const old = socket;
		socket = undefined;
		if (!old) return;
		old.onopen = old.onmessage = old.onclose = old.onerror = null;
		old.close();
	};
	const end = (value: Ending) => {
		if (over) return;
		over = true;
		clearInterval(beat);
		drop();
		ending.resolve(value);
	};
	const answer = (type: 'received' | 'expired' | 'failed', sid: string) => {
		if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, sid }));
	};

	async function submitted(sid: string, sealed: string): Promise<void> {
		const values = await openForm(form, sealed);
		if (taken) return answer('received', taken.sid);
		if (over) return;
		if (!values) return answer('failed', sid);
		if (expired()) return answer('expired', sid);
		const received: Ending = { status: 'received', values, at: Date.now() };
		taken = { sid, ending: received };
		answer('received', sid);
		setTimeout(() => end(received), LINK.confirm);
	}

	function connect(): void {
		if (over) return;
		heard = pinged = Date.now();
		const current = new WebSocket(url, [HOLD_PROTOCOL, form.token]);
		socket = current;
		current.onopen = () => {
			reached = true;
			pause = LINK.pause;
			connected.resolve(undefined);
			if (taken) answer('received', taken.sid);
		};
		current.onmessage = ({ data }) => {
			heard = Date.now();
			const frame = frameOf(data);
			if (frame?.type === 'submission') void submitted(frame.sid, frame.sealed);
			if (frame?.type === 'confirmed' && taken) end(taken.ending);
		};
		current.onclose = reconnect;
	}

	function reconnect(): void {
		drop();
		setTimeout(connect, pause);
		pause = Math.min(pause * 2, LINK.longestPause);
	}

	const beat = setInterval(() => {
		const now = Date.now();
		if (!taken && expired()) return end({ status: 'expired' });
		if (!reached && now - started > LINK.connect) return end({ status: 'failed', reason: `no connection to ${origin} within ${LINK.connect / 1000} s` });
		if (!socket) return;
		if (now - heard > LINK.silent) reconnect();
		else if (now - pinged > LINK.ping && socket.readyState === WebSocket.OPEN) {
			pinged = now;
			socket.send('ping');
		}
	}, 1_000);
	connect();

	return {
		connected: connected.promise,
		ending: ending.promise,
		cancel() {
			if (!taken) end({ status: 'cancelled' });
		},
	};
}
