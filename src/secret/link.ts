import { isRecord, isString } from '../core/check.ts';
import { keepSocket } from '../core/socket.ts';
import { deferred } from './deferred.ts';
import { openForm, type SecretForm, type SecretValues } from './form.ts';
import { HOLD_PROTOCOL } from './host.ts';

export const LINK = { connect: 15_000, confirm: 5_000 };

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

function frameOf(text: string): { type: 'submission'; sid: string; sealed: string } | { type: 'confirmed' } | undefined {
	let frame: unknown;
	try {
		frame = JSON.parse(text);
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
	const started = Date.now();
	let reached = false;
	let taken: { sid: string; ending: Ending } | undefined;
	let over = false;

	const expired = () => Date.now() >= form.exp * 1000;
	const end = (value: Ending) => {
		if (over) return;
		over = true;
		clearInterval(beat);
		socket.close();
		ending.resolve(value);
	};
	const answer = (type: 'received' | 'expired' | 'failed', sid: string) => socket.send(JSON.stringify({ type, sid }));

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

	const socket = keepSocket({
		url: `${origin.replace(/^http/, 'ws')}/secret/hold`,
		protocols: [HOLD_PROTOCOL, form.token],
		onOpen() {
			reached = true;
			connected.resolve(undefined);
			if (taken) answer('received', taken.sid);
		},
		onMessage(text) {
			const frame = frameOf(text);
			if (frame?.type === 'submission') void submitted(frame.sid, frame.sealed);
			if (frame?.type === 'confirmed' && taken) end(taken.ending);
		},
	});
	const beat = setInterval(() => {
		if (!taken && expired()) return end({ status: 'expired' });
		if (!reached && Date.now() - started > LINK.connect) end({ status: 'failed', reason: `no connection to ${origin} within ${LINK.connect / 1000} s` });
	}, 1_000);

	return {
		connected: connected.promise,
		ending: ending.promise,
		cancel() {
			end({ status: 'cancelled' });
		},
	};
}
