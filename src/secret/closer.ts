import { text } from 'node:stream/consumers';
import { sleep } from '../chat/calls.ts';
import { openSession } from '../commands/session.ts';
import { isRecord } from '../core/check.ts';
import { isBody, isSent } from '../core/guards.ts';

const REPEAT = { tries: 5, pause: 30_000 };

const job: unknown = JSON.parse(await text(process.stdin));
if (!isRecord(job) || !isSent(job.sent) || !isBody(job.body)) process.exit(2);
const { sent, body } = job;
const session = await openSession({ env: process.env, roots: [], cwd: process.cwd(), log: () => {}, signal: new AbortController().signal, command: 'secret ask' });
for (let left = REPEAT.tries; left > 0; left--) {
	const edited = await session.chat.edit(sent, body).catch(() => undefined);
	if (edited?.kind === 'ok') break;
	if (left > 1) await sleep(REPEAT.pause);
}
process.exit(0);
