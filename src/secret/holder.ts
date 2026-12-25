import { spawn } from 'node:child_process';
import { writeSync } from 'node:fs';
import { extname } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sendForm } from '../chat/create.ts';
import { sleep } from '../chat/calls.ts';
import { mergeLabels } from '../core/labels.ts';
import type { Body, Labels, Sent } from '../core/types.ts';
import { findSecret, KEY_NAMES } from '../commands/config.ts';
import { done, Failed, failed, failureOf, fromOutcome, type Result } from '../commands/result.ts';
import { openSession, type Session } from '../commands/session.ts';
import { runShell } from '../commands/shell.ts';
import { deferred } from './deferred.ts';
import { newForm } from './form.ts';
import { type Hold, holdRoot, openHold } from './hold.ts';
import { type HoldJob, parseJob, TAKEN } from './job.ts';
import { openLink, registerForm } from './link.ts';
import { closedBody, openBody } from './message.ts';

const REPEAT = { tries: 5, pause: 30_000 };
const HANDOVER = 2_000;
const CANCELLED = { error: 'refused', code: 'cancelled', message: 'the request was cancelled, and no value is held' } as const;

const stop = new AbortController();
const quit = new AbortController();
const aborted = (signal: AbortSignal) => new Promise<undefined>((resolve) => (signal.aborted ? resolve(undefined) : signal.addEventListener('abort', () => resolve(undefined), { once: true })));
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => stop.abort());
stop.signal.addEventListener('abort', () => quit.abort());

const job = deferred<HoldJob | undefined>();
const known = deferred<boolean>();
createInterface({ input: process.stdin })
	.on('line', (line) => (line === TAKEN ? known.resolve(true) : job.resolve(parseJob(line))))
	.on('close', () => {
		job.resolve(undefined);
		known.resolve(false);
	});

function tell(result: Result): void {
	try {
		writeSync(1, `${JSON.stringify(result)}\n`);
	} catch {
		known.resolve(false);
	}
}

async function repeated(attempt: () => Promise<boolean>, over: Promise<unknown>): Promise<void> {
	let ended = false;
	void over.then(() => {
		ended = true;
	});
	for (let left = REPEAT.tries; left > 0; left--) {
		if ((await attempt().catch(() => false)) || ended) return;
		if (left > 1) await Promise.race([sleep(REPEAT.pause), over]);
		if (ended) return;
	}
}

function startCloser(): (sent: Sent, body: Body) => Promise<void> {
	const here = fileURLToPath(import.meta.url);
	const closer = spawn(process.execPath, [fileURLToPath(new URL(`closer${extname(here)}`, import.meta.url))], { cwd: '/', detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
	closer.on('error', () => {});
	closer.stdin.on('error', () => {});
	closer.unref();
	return (sent, body) => Promise.race([new Promise<void>((resolve) => closer.stdin.end(JSON.stringify({ sent, body }), () => resolve())), sleep(HANDOVER)]);
}

async function hosted({ config }: Session): Promise<{ origin: string; uploadKey: string }> {
	const { origin } = config.views;
	const uploadKey = await findSecret(process.env, KEY_NAMES.upload);
	if (origin === undefined || uploadKey === undefined) throw new Failed({ error: 'no-view-host', message: 'no view host is deployed: a person runs telegram-agent-ui view deploy. Nothing was sent' });
	return { origin, uploadKey };
}

async function held(root: string): Promise<Hold> {
	try {
		return await openHold(root);
	} catch (error) {
		throw new Failed({ error: 'refused', code: 'no-holder', message: `no socket can be opened in ${root}: ${error instanceof Error && 'code' in error ? String(error.code) : 'unknown'}. Nothing was sent` });
	}
}

async function prepare(job: HoldJob): Promise<void> {
	const session = await openSession({ env: process.env, roots: [], cwd: process.cwd(), log: () => {}, signal: stop.signal, command: 'secret ask' });
	const host = await hosted(session);
	const labels = mergeLabels(session.config.labels);
	const place = holdRoot(process.env);
	if (!place.ok) return tell(failed({ error: 'refused', code: 'no-holder', message: `${place.reason}. Nothing was sent` }));
	const hold = await held(place.root);
	try {
		await serve(job, { session, host, labels, hold });
	} finally {
		hold.close();
	}
}

type Ready = { session: Session; host: { origin: string; uploadKey: string }; labels: Labels; hold: Hold };

async function serve({ spec, topic, replyTo, onReceived }: HoldJob, { session, host, labels, hold }: Ready): Promise<void> {
	hold.forgotten.addEventListener('abort', () => quit.abort());
	void aborted(stop.signal).then(hold.close);
	const form = await newForm(spec, Date.now());
	const refusal = await registerForm(form, host);
	if (refusal !== undefined) return tell(failed({ error: 'no-view-host', message: `${refusal}. Nothing was sent` }));
	const link = openLink(form, host.origin);
	void aborted(quit.signal).then(link.cancel);
	void known.promise.then((learned) => (learned ? undefined : quit.abort()));
	const early = await Promise.race([link.connected, link.ending]);
	if (early) return tell(failed(early.status === 'failed' ? { error: 'no-view-host', message: `${early.reason}. Nothing was sent` } : CANCELLED));

	const handOver = startCloser();
	const url = `${host.origin}/secret?r=${form.r}`;
	const outcome = await sendForm(session.chat, openBody(spec, labels), { text: labels.secretButton, url }, { ...(topic !== undefined ? { topic } : {}), ...(replyTo !== undefined ? { replyTo } : {}) });
	const sent: Sent | undefined = outcome.kind === 'ok' ? outcome.sent : undefined;
	if (!sent) return tell(fromOutcome(outcome, () => ({})));
	if (!quit.signal.aborted) tell(done({ status: 'waiting', id: hold.id, sent, expiresAt: form.exp * 1000 }));

	const ending = await link.ending;
	if (ending.status === 'received' && (await known.promise) && hold.keep(ending.values, ending.at + spec.minutes * 60_000)) {
		const fields = Object.keys(ending.values);
		void handOver(sent, closedBody(spec, 'received', labels));
		if (onReceived !== undefined) void repeated(() => runShell(onReceived, { sent, fields }).then(() => true), hold.ended);
		await hold.ended;
		return;
	}
	const status = ending.status === 'expired' ? 'expired' : 'cancelled';
	hold.end({ status });
	tell(failed(CANCELLED));
	await Promise.all([handOver(sent, closedBody(spec, status, labels)), hold.ended]);
}

const given = await job.promise;
if (given) await prepare(given).catch((error: unknown) => tell(failed(failureOf(error))));
process.exit(given ? 0 : 2);
