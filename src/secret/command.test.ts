import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeConfig, readConfig } from '../commands/config.ts';
import { GROUP } from '../telegram/fake-server.ts';
import { ORIGIN, UPLOAD_KEY, USER } from '../view/fixtures.ts';
import { holds, newSid, pageOf, SPEC, until } from './fixtures.ts';
import { alive, buttonOf, fakeRelay, machine, NODE_MAJOR, parsed, RUNTIME, textOf } from './machine.ts';

setDefaultTimeout(240_000);

const VALUE = ' pässwörd "\\ 密码 🔑 ';
const HOUR = 3_600_000;
const UNKNOWN = { code: 1, out: '', err: 'telegram-agent-ui: no secret of this id is held: it expired, was forgotten or never existed. Ask again\n' };
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function prepared(options: { formats?: unknown[]; env?: Record<string, string>; chat?: number } = {}) {
	const relay = fakeRelay(options);
	const at = await machine(relay.origin, options);
	cleanups.push(relay.stop, at.stop);
	const frame = (count = 1) => until(() => relay.frames[count - 1], 15_000, `frame ${count}`);
	return { ...at, relay, frame };
}
async function waiting(options: { spec?: unknown; args?: string[]; before?: (at: Awaited<ReturnType<typeof prepared>>) => void } = {}) {
	const at = await prepared();
	options.before?.(at);
	const asked = parsed(await at.ask(options.spec, options.args).result);
	expect(asked).toMatchObject({ exit: 0, status: 'waiting' });
	return { ...at, asked, id: String(asked.id), form: await at.form() };
}
async function received(values: Record<string, string> = { password: VALUE }, options: Parameters<typeof waiting>[0] = {}) {
	const at = await waiting(options);
	at.relay.submit(newSid(), await at.form.sealed(values));
	expect(parsed(await at.secret('wait', at.id, '--seconds', '50'))).toMatchObject({ exit: 0, status: 'received' });
	const run = (...args: string[]) => at.secret('run', at.id, ...args);
	return { ...at, run };
}
const SHOW = [process.execPath, '-e', 'console.log([...Buffer.from(process.env.V ?? "")].join(), [...Buffer.from(await Bun.stdin.text())].join())'];
const bytes = (text: string) => [...Buffer.from(text)].join();
const near = (at: unknown, ms: number) => Math.abs(Number(at) - Date.now() - ms) < 60_000;

function scratch(): string {
	const dir = mkdtempSync(join(tmpdir(), 'tau-scratch-'));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

if (NODE_MAJOR !== undefined && NODE_MAJOR < 22) {
	test('secret ask on an older Node names Node 22 and sends nothing', async () => {
		const at = await prepared();
		const { exit, message } = parsed(await at.ask().result);
		expect({ exit, message }).toEqual({ exit: 1, message: expect.stringContaining('needs Node 22 or newer') as never });
		expect(at.server.received).toEqual([]);
	});
} else {
	describe('secret ask', () => {
		test('returns with the id once the message is out, and wait prints the filled fields and the end', async () => {
			const at = await waiting();
			expect(at.asked).toEqual({ exit: 0, status: 'waiting', id: expect.stringMatching(/^[\w-]{22}$/), sent: { chat: USER, message: 1001, date: expect.any(Number), files: [] }, expiresAt: expect.any(Number) } as never);
			expect(near(at.asked.expiresAt, 24 * HOUR)).toBe(true);
			expect(at.form.request.exp * 1000).toBe(Number(at.asked.expiresAt));
			expect(at.form.url).toStartWith(`${ORIGIN}/secret?r=`);
			const [message] = at.server.calls('sendRichMessage');
			for (const line of [SPEC.title, SPEC.reason, 'Asked by CI runners', 'Works once, within 24 h.']) expect(textOf(message?.payload ?? {})).toContain(line);
			expect(at.relay.registered).toEqual([{ authorization: `Bearer ${UPLOAD_KEY}`, body: { id: at.form.request.id, exp: at.form.request.exp, digest: expect.stringMatching(/^[\w-]{43}$/) } }]);
			expect(parsed(await at.secret('wait', at.id, '--seconds', '0'))).toEqual({ exit: 0, status: 'waiting' });
			const wait = at.secret('wait', at.id, '--seconds', '50');
			const sid = newSid();
			at.relay.submit(sid, await at.form.sealed({ password: VALUE }));
			const told = parsed(await wait);
			expect(told).toEqual({ exit: 0, status: 'received', fields: ['password'], expiresAt: expect.any(Number) } as never);
			expect(near(told.expiresAt, 2 * HOUR)).toBe(true);
			expect(parsed(await at.secret('wait', at.id, '--seconds', '0'))).toEqual(told);
			expect(at.relay.frames).toEqual([{ type: 'received', sid }]);
			const edit = await at.edited();
			expect(edit).toMatchObject({ message_id: 1001 });
			expect(edit.reply_markup).toBeUndefined();
			expect(textOf(edit)).toContain('Received. It is forgotten after 2 h.');
		});

		test('goes into a topic as a reply, and --on-received gets the message and the field names until it exits 0', async () => {
			const at = await prepared();
			writeFileSync(join(at.work, 'hello.md'), 'Hello');
			const hello = parsed(await at.start(['send', 'hello.md']).result);
			const asked = parsed(await at.ask(SPEC, ['--topic', '41', '--reply-to', String(hello.message), '--on-received', 'echo noise; echo noise >&2; cat >> got.jsonl']).result);
			expect(asked).toMatchObject({ status: 'waiting', sent: { topic: 41 } });
			expect(at.server.calls('sendRichMessage').at(-1)?.payload).toMatchObject({ message_thread_id: 41, reply_parameters: { message_id: hello.message } });
			const url = buttonOf(at.server.calls('sendRichMessage').at(-1)?.payload ?? {});
			at.relay.submit(newSid(), await pageOf(new URL(url).searchParams.get('r') ?? '').sealed({ password: 'made-up-Value-42' }));
			const got = join(at.work, 'got.jsonl');
			await until(() => existsSync(got) && readFileSync(got, 'utf8').endsWith('\n'), 15_000, 'the command');
			expect(JSON.parse(readFileSync(got, 'utf8'))).toEqual({ sent: asked.sent, fields: ['password'] });
		});

		test('goes to the private chat from a repository whose project has a group', async () => {
			const at = await prepared();
			spawnSync('git', ['init', '--quiet', at.work]);
			await changeConfig(at.env, readConfig, (now) => ({ ...now, chats: { web: GROUP }, projects: { [realpathSync(at.work)]: 'web' } }));
			writeFileSync(join(at.work, 'hello.md'), 'Hello');
			expect(parsed(await at.start(['send', 'hello.md']).result)).toMatchObject({ exit: 0, chat: GROUP });
			expect(parsed(await at.ask(SPEC).result)).toMatchObject({ status: 'waiting', sent: { chat: USER } });
			expect(at.server.calls('sendRichMessage').at(-1)?.payload).toMatchObject({ chat_id: USER });
		});

		test('the holder may write no memory dump, also where the shell that asks allows one', async () => {
			const at = await prepared();
			const allowed = 'ulimit -S -c "$(ulimit -H -c)"';
			parsed(await at.ask(SPEC, ['--on-received', 'ulimit -H -c > dump'], allowed).result);
			at.relay.submit(newSid(), await (await at.form()).sealed({ password: VALUE }));
			const dump = join(at.work, 'dump');
			await until(() => existsSync(dump) && readFileSync(dump, 'utf8').endsWith('\n'), 15_000, 'the command');
			expect(readFileSync(dump, 'utf8')).toBe('0\n');
		});

		test('answers a submission it cannot open with failed and still takes a good one', async () => {
			const [at, other] = [await waiting(), await waiting()];
			const { form } = at;
			const bad = [await other.form.sealed({ password: VALUE }), await form.sealed({}), await form.sealed({ password: 'x'.repeat(4001) }), 'AAAA'];
			for (const sealed of bad) at.relay.submit(newSid(), sealed);
			await at.frame(bad.length);
			expect(at.relay.frames.map(({ type }) => type)).toEqual(bad.map(() => 'failed'));
			at.relay.submit(newSid(), await form.sealed({ password: VALUE, code: '482913' }));
			expect(parsed(await at.secret('wait', at.id)).fields).toEqual(['password', 'code']);
		});

		test('of two submissions at once one is held, and both get its id', async () => {
			const at = await waiting();
			at.relay.on.received = (nth) => (nth === 2 ? 'confirm' : 'silent');
			const values = ['first', 'second'];
			const sealed = await Promise.all(values.map((password) => at.form.sealed({ password })));
			const sids = [newSid(), newSid()];
			for (const i of [0, 1]) at.relay.submit(sids[i] ?? '', sealed[i] ?? '');
			await at.secret('wait', at.id);
			await at.frame(2);
			const [one, two] = at.relay.frames;
			expect(one).toEqual(two as never);
			expect((await at.secret('run', at.id, '--env', 'V=password', '--', ...SHOW)).out).toBe(`${bytes(values[sids.indexOf(one?.sid ?? '')] ?? '')} \n`);
		});

		test('a connection lost right after the submission is made again with the same token and reports it again', async () => {
			const at = await waiting();
			at.relay.on.received = (nth) => (nth === 1 ? 'cut' : 'confirm');
			const sid = newSid();
			at.relay.submit(sid, await at.form.sealed({ password: VALUE }));
			expect(parsed(await at.secret('wait', at.id))).toMatchObject({ status: 'received' });
			expect(at.relay.frames).toEqual([{ type: 'received', sid }, { type: 'received', sid }]);
			expect(at.relay.protocols).toHaveLength(2);
			expect(at.relay.protocols[0]).toMatch(/^telegram-agent-ui\.secret, ?[\w-]{43}$/);
			expect(at.relay.protocols[1]).toBe(at.relay.protocols[0] ?? '');
		});

		test('without a confirmation the values still count', async () => {
			const at = await waiting();
			at.relay.on.received = () => 'silent';
			at.relay.submit(newSid(), await at.form.sealed({ password: VALUE }));
			expect(parsed(await at.secret('wait', at.id, '--seconds', '20'))).toMatchObject({ status: 'received' });
		});

		test('forget before the submission cancels the form, tells who waits and edits the message', async () => {
			const at = await waiting();
			const wait = at.secret('wait', at.id, '--seconds', '50');
			await at.heardWait();
			expect(parsed(await at.secret('forget', at.id))).toEqual({ exit: 0, status: 'cancelled' });
			expect(parsed(await wait)).toMatchObject({ exit: 1, code: 'cancelled' });
			expect(textOf(await at.edited())).toContain('Cancelled. Nothing was received.');
			await at.gone();
			expect(at.holding()).toBe(false);
		});

		test('forgotten while the values wait for their confirmation, the message says cancelled and --on-received does not run', async () => {
			const at = await waiting({ args: ['--on-received', 'cat >> got.jsonl'] });
			at.relay.on.received = () => 'silent';
			at.relay.submit(newSid(), await at.form.sealed({ password: VALUE }));
			await at.frame();
			expect(parsed(await at.secret('forget', at.id))).toEqual({ exit: 0, status: 'cancelled' });
			await at.gone();
			expect(textOf(await at.edited())).toContain('Cancelled. Nothing was received.');
			expect(at.server.calls('editMessageText')).toHaveLength(1);
			expect(existsSync(join(at.work, 'got.jsonl'))).toBe(false);
		});

		test.each(['SIGKILL', 'SIGTERM'] as const)('ended by %s before it could tell the id, ask cancels the form', async (signal) => {
			const at = await prepared();
			const release = at.server.stall('sendRichMessage');
			const { child, result } = at.ask();
			await at.server.waitFor('sendRichMessage');
			child.kill(signal);
			await at.relay.left();
			release();
			if (signal === 'SIGTERM') expect(parsed(await result)).toMatchObject({ exit: 1, code: 'cancelled' });
			await at.gone();
			expect(textOf(await at.edited())).toContain('Cancelled. Nothing was received.');
		});

		test('24 hours after the message the form has expired, and a late submission is not taken', async () => {
			const at = await waiting();
			const sealed = await at.form.sealed({ password: VALUE });
			at.ahead(24 * HOUR - 60_000);
			await Bun.sleep(1_500);
			expect(await at.secret('run', at.id, '--env', 'V=password', '--', 'echo', 'ran')).toEqual({ code: 1, out: '', err: 'telegram-agent-ui: the user has not sent this secret yet: run secret wait\n' });
			const wait = at.secret('wait', at.id, '--seconds', '50');
			await at.heardWait();
			at.ahead(24 * HOUR + 1_000);
			at.relay.submit(newSid(), sealed);
			expect(parsed(await wait)).toMatchObject({ exit: 1, code: 'expired' });
			expect(textOf(await at.edited())).toContain('Expired. Nothing was received.');
			await at.gone();
			expect(at.relay.frames.map(({ type }) => type)).not.toContain('received');
		});

		test('the message gets its last text also when the directory of ask is gone', async () => {
			const at = await waiting();
			rmSync(at.work, { recursive: true });
			at.relay.submit(newSid(), await at.form.sealed({ password: VALUE }));
			expect(textOf(await at.edited())).toContain('Received. It is forgotten after 2 h.');
		});

		test('a signal to every process of ask, as a service stop sends it, still gives the message its last text', async () => {
			const at = await waiting();
			await at.secret('wait', at.id, '--seconds', '0');
			const [closer = 0] = spawnSync('pgrep', ['-P', String(at.holder())], { encoding: 'utf8' }).stdout.trim().split('\n').map(Number);
			expect(closer).toBeGreaterThan(1);
			for (const pid of [closer, at.holder()]) process.kill(pid, 'SIGTERM');
			expect(textOf(await at.edited())).toContain('Cancelled. Nothing was received.');
			await until(() => !alive(closer), 15_000, 'the end of the closer');
		});

		test('a killed holder ends ask as uncertain', async () => {
			const at = await prepared();
			at.server.stall('sendRichMessage');
			const { result } = at.ask();
			await at.server.waitFor('sendRichMessage');
			process.kill(at.holder(), 'SIGKILL');
			expect(parsed(await result)).toMatchObject({ exit: 4, error: 'uncertain' });
		});

		test('a message Telegram refuses ends ask and the holder', async () => {
			const at = await prepared();
			at.server.fail('sendRichMessage', { status: 400, description: 'Bad Request: chat not found' });
			expect(parsed(await at.ask().result)).toMatchObject({ code: 'server', error: 'refused', message: 'Bad Request: chat not found' });
			await at.gone();
			expect(at.holding()).toBe(false);
		});

		test.each([
			['a host without the relay', { formats: [1, 'answers', 'roles'] }, {}, 'telegram-agent-ui view deploy'],
			['a machine without a runtime directory', {}, { XDG_RUNTIME_DIR: '' }, 'XDG_RUNTIME_DIR'],
			['a group chat', { chat: GROUP }, {}, 'only in a private chat'],
			['fake mode', {}, { TELEGRAM_AGENT_UI_FAKE: '/tmp/unused' }, 'fake mode'],
		])('on %s it is refused before anything is sent', async (what, options, env, message) => {
			if (what.includes('runtime') && process.platform !== 'linux') return;
			const at = await prepared({ ...options, env: { ...env } as Record<string, string> });
			const refused = parsed(await at.ask().result);
			expect(refused.message).toContain(message);
			expect(refused.error).not.toBeUndefined();
			expect(at.server.received).toEqual([]);
			expect(at.relay.registered).toEqual([]);
		});

		test('a spec that breaks its format is refused with its reason', async () => {
			const at = await prepared();
			expect(parsed(await at.ask({ ...SPEC, minutes: 1441 }).result)).toMatchObject({ error: 'refused', code: 'shape', message: expect.stringContaining('minutes') } as never);
			expect(at.server.received).toEqual([]);
		});
	});

	describe('secret run', () => {
		test('gives a command the exact bytes in its environment and on its stdin, again and again', async () => {
			const { run } = await received({ password: VALUE, code: '482913' });
			expect(await run('--env', 'V=password', '--stdin', 'code', '--', ...SHOW)).toEqual({ code: 0, err: '', out: `${bytes(VALUE)} ${bytes('482913')}\n` });
			expect((await run('--stdin', 'password', '--', ...SHOW)).out).toBe(` ${bytes(VALUE)}\n`);
			expect(await run('--env=A=code', '--env', 'B=code', '--', 'sh', '-c', '[ "$A" = "$B" ] && [ ${#A} = 6 ] && echo same')).toEqual({ code: 0, out: 'same\n', err: '' });
		});

		test('masks the values in both outputs, one written in two pieces and one split inside a character included', async () => {
			const { run } = await received({ password: 'made-up-密-42' });
			const script = 'printf "%s-" "$V"; printf %s "$V" | base64; printf "made-up-\\345\\257"; sleep 0.3; printf "\\206-42\\n"; printf "%s" "$V" >&2';
			expect(await run('--env', 'V=password', '--', 'sh', '-c', script)).toEqual({ code: 0, out: '***-***\n***\n', err: '***' });
		});

		test('hands on the arguments unchanged and starts no shell', async () => {
			const { run } = await received();
			const args = ['--env', '$V', '--', '; echo x', '-e'];
			expect((await run('--env', 'V=password', '--', process.execPath, '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...args)).out).toContain(JSON.stringify(args).slice(1));
		});

		test("exits with the command's code, 128+n after a signal, 127 without the command and 126 when it cannot start", async () => {
			const { run } = await received();
			const blocked = join(scratch(), 'script');
			writeFileSync(blocked, '');
			chmodSync(blocked, 0o644);
			const code = async (...command: string[]) => (await run('--env', 'V=password', '--', ...command)).code;
			expect(await code('sh', '-c', 'exit 7')).toBe(7);
			expect(await code('sh', '-c', 'kill -9 $$')).toBe(137);
			expect(await code('no-such-command-here')).toBe(127);
			expect(await code(blocked)).toBe(126);
		});

		test.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)('passes %s on to the command', async (signal) => {
			const { start, id } = await received();
			const ready = join(scratch(), 'ready');
			const { child, result } = start(['secret', 'run', id, '--env', 'V=password', '--', 'bash', '-c', `trap 'echo caught; exit 5' ${signal.slice(3)}; touch "${ready}"; for i in {1..400}; do sleep 0.05; done`]);
			await until(() => existsSync(ready), 15_000, 'the start of the command');
			child.kill(signal);
			expect(await result).toEqual({ code: 5, out: 'caught\n', err: '' });
		});

		test('ends the command when the reader of its output goes away', async () => {
			const { start, id } = await received();
			expect((await start(['secret', 'run', id, '--env', 'V=password', '--', 'yes'], { reader: 'head -c 10' }).result).code).toBe(141);
			const deaf = 'trap "" PIPE; for i in $(seq 20000); do echo line; done 2>/dev/null; exit 0';
			expect((await start(['secret', 'run', id, '--env', 'V=password', '--', 'sh', '-c', deaf], { reader: 'head -c 10' }).result).code).toBe(141);
		});

		test('a second command gets busy while the first one runs, and its end or its crash frees the secret', async () => {
			const { start, run, id } = await received();
			for (const signal of [undefined, 'SIGKILL'] as const) {
				const dir = scratch();
				const [ready, go] = [join(dir, 'ready'), join(dir, 'go')];
				const first = start(['secret', 'run', id, '--env', 'V=password', '--', 'sh', '-c', `touch "${ready}"; while [ -d "${dir}" ] && [ ! -e "${go}" ]; do sleep 0.05; done`]);
				await until(() => existsSync(ready), 15_000, 'the start of the first command');
				expect(await run('--env', 'V=password', '--', 'echo', 'ran')).toEqual({ code: 1, out: '', err: expect.stringContaining('busy') as never });
				if (signal) first.child.kill(signal);
				else writeFileSync(go, '');
				await first.child.exited;
				expect(await run('--env', 'V=password', '--', 'echo', 'ran')).toEqual({ code: 0, out: 'ran\n', err: '' });
				writeFileSync(go, '');
			}
		});

		test('refuses a field the form did not bring, a value no environment takes and a call without a command, and quotes no value', async () => {
			const { run } = await received({ password: 'made-up\0Value' });
			const refused = [
				await run('--env', 'V=code', '--', ...SHOW),
				await run('--env', 'V=constructor', '--', ...SHOW),
				await run('--env', 'V=password', '--', ...SHOW),
				await run('--env', 'V=password'),
				await run('--', ...SHOW),
				await run('--env', 'V-W=password', '--', ...SHOW),
				await run('--shell', '--', ...SHOW),
			];
			for (const { out, err } of refused) {
				expect(out).toBe('');
				expect(err).not.toContain('made-up');
			}
			expect(refused.map(({ code }) => code)).toEqual([1, 1, 1, 2, 2, 2, 2]);
			expect(refused[0]?.err).toContain('the form brought no "code", only: password');
			expect(refused[1]?.err).toContain('the form brought no "constructor", only: password');
			expect(refused[2]?.err).toContain('the value of password holds a NUL character');
			expect((await run('--stdin', 'password', '--', ...SHOW)).out).toBe(` ${bytes('made-up\0Value')}\n`);
		});
	});

	describe('the end of a secret', () => {
		test.each([
			['2 hours', SPEC, 2 * HOUR],
			['the time of the spec', { ...SPEC, minutes: 5 }, 5 * 60_000],
		])('after %s by the wall clock run and wait get nothing, and the holder is gone', async (_, spec, life) => {
			const { run, secret, id, ahead, gone, holding } = await received(undefined, { spec });
			ahead(life - 30_000);
			expect((await run('--env', 'V=password', '--', 'true')).code).toBe(0);
			ahead(life);
			expect(await run('--env', 'V=password', '--', 'echo', 'ran')).toEqual(UNKNOWN);
			await gone();
			expect(holding()).toBe(false);
			expect(parsed(await secret('wait', id))).toMatchObject({ error: 'refused', code: 'unknown-secret' });
		});

		test('forget ends the holder at once', async () => {
			const { run, secret, id, gone } = await received();
			expect(parsed(await secret('forget', id))).toEqual({ exit: 0, status: 'cancelled' });
			await gone();
			expect(await run('--env', 'V=password', '--', 'echo', 'ran')).toEqual(UNKNOWN);
			expect(parsed(await secret('forget', id))).toMatchObject({ code: 'unknown-secret' });
		});

		const ended = (at: { holder: () => number }) => until(() => !alive(at.holder()), 5_000, 'the end of the holder');

		test('forget ends the holder while the command of --on-received still runs', async () => {
			const at = await received(undefined, { args: ['--on-received', 'touch started; sleep 25'] });
			await until(() => existsSync(join(at.work, 'started')), 15_000, 'the command');
			await at.secret('forget', at.id);
			await ended(at);
		});

		test('the end of the minutes ends the holder while Telegram holds the edit back', async () => {
			const at = await received(undefined, { before: ({ server }) => void server.stall('editMessageText') });
			await at.server.waitFor('editMessageText');
			at.ahead(2 * HOUR + 1_000);
			await ended(at);
		});

		test.each(['SIGTERM', 'SIGINT'] as const)('%s ends secret wait at once, and the form stays open', async (signal) => {
			const at = await waiting();
			const { child, result } = at.start(['secret', 'wait', at.id, '--seconds', '50']);
			await at.heardWait();
			const stopped = performance.now();
			child.kill(signal);
			expect(parsed(await result)).toEqual({ exit: 0, status: 'waiting' });
			expect(performance.now() - stopped).toBeLessThan(10_000);
			at.relay.submit(newSid(), await at.form.sealed({ password: VALUE }));
			expect(parsed(await at.secret('wait', at.id, '--seconds', '50'))).toMatchObject({ status: 'received' });
		});

		test('the end of the minutes ends the holder while a stopped secret wait is still connected', async () => {
			const at = await waiting();
			const { child } = at.start(['secret', 'wait', at.id, '--seconds', '50']);
			await at.heardWait();
			child.kill('SIGSTOP');
			at.relay.submit(newSid(), await at.form.sealed({ password: VALUE }));
			expect(parsed(await at.secret('wait', at.id, '--seconds', '50'))).toMatchObject({ status: 'received' });
			at.ahead(2 * HOUR + 1_000);
			await ended(at);
			child.kill('SIGKILL');
		});

		test('forget during the confirmation ends the holder at once', async () => {
			const at = await waiting();
			at.relay.on.received = () => 'silent';
			at.relay.submit(newSid(), await at.form.sealed({ password: VALUE }));
			await at.frame();
			await at.secret('forget', at.id);
			await until(() => !alive(at.holder()), 3_000, 'the end of the holder');
		});

		test.each(['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL'] as const)('after %s to the holder run gets nothing', async (signal) => {
			const { run, holder } = await received();
			process.kill(holder(), signal);
			await until(() => !alive(holder()), 15_000, 'the end of the holder');
			expect(await run('--env', 'V=password', '--', 'echo', 'ran')).toEqual(UNKNOWN);
		});

		test('a signal takes the values away while Telegram holds the edit back', async () => {
			const at = await waiting();
			const release = at.server.stall('editMessageText');
			at.relay.submit(newSid(), await at.form.sealed({ password: VALUE }));
			await at.server.waitFor('editMessageText');
			process.kill(at.holder(), 'SIGTERM');
			await until(() => !at.holding(), 15_000, 'the end of the socket');
			expect(await at.secret('run', at.id, '--env', 'V=password', '--', 'echo', 'ran')).toEqual(UNKNOWN);
			release();
			await at.gone();
		});

		test('a failed edit costs no value', async () => {
			const at = await received(undefined, { before: ({ server }) => server.fail('editMessageText', { status: 400, description: 'Bad Request: refused in a test' }) });
			await at.edited();
			expect((await at.run('--env', 'V=password', '--', 'true')).code).toBe(0);
		});

		test('an unknown id gets the same line, one that starts with a dash included', async () => {
			const { secret } = await prepared();
			for (const id of ['AAAAAAAAAAAAAAAAAAAAAA', '-AAAAAAAAAAAAAAAAAAAAA', '--AAAAAAAAAAAAAAAAAAAA', '../x']) {
				expect(await secret('run', id, '--env', 'V=password', '--', 'echo', 'ran')).toEqual(UNKNOWN);
				for (const command of ['wait', 'forget']) expect(parsed(await secret(command, id))).toMatchObject({ code: 'unknown-secret' });
			}
		});
	});

	test('no value, token, private key or id is in a file, an output, a request to Telegram or an argument list, a reply before the edit included', async () => {
		const value = 'made-up-Value-42';
		const at = await prepared();
		const listening = at.start(['listen', '--on-update', 'cat >> updates.jsonl']);
		await at.server.waitFor('getUpdates');
		const release = at.server.stall('editMessageText');
		const asked = parsed(await at.ask(SPEC, ['--on-received', 'cat >> got.jsonl']).result);
		const id = String(asked.id);
		at.list();
		const form = await at.form();
		at.server.reply(1001, 'Which password?');
		const updates = join(at.work, 'updates.jsonl');
		await until(() => existsSync(updates) && readFileSync(updates, 'utf8').includes('Which password?'), 30_000, 'the reply');
		const wait = at.secret('wait', id, '--seconds', '50');
		at.relay.submit(newSid(), await form.sealed({ password: value }));
		expect(parsed(await wait)).toMatchObject({ status: 'received' });
		release();
		expect(await at.secret('run', id, '--env', 'V=password', '--', 'sh', '-c', 'echo "$V" >&2; printf %s "$V" | base64; exit 3')).toEqual({ code: 3, out: '***\n', err: '***\n' });
		await at.secret('run', id, '--env', 'V=password', '--', 'no-such-command-here');
		await until(() => existsSync(join(at.work, 'got.jsonl')), 15_000, 'the command');
		at.list();
		listening.child.kill('SIGTERM');
		await listening.result;

		const telegram = at.server.received.map(({ payload }) => JSON.stringify(payload));
		const everywhere = Buffer.concat([...at.files(), ...[...at.outputs, ...at.lists, ...telegram].map((text) => Buffer.from(text))]);
		for (const known of [SPEC.reason, 'Which password?', form.r, 'holder', '"fields":["password"]']) expect(everywhere.includes(known), known.slice(0, 20)).toBe(true);
		const token = at.relay.protocols[0]?.split(',')[1]?.trim() ?? '';
		expect([token, at.privateKey()].map((text) => text.length)).toEqual([43, 43]);
		for (const [what, secret] of Object.entries({ value: Buffer.from(value), token: Buffer.from(token, 'base64url'), key: Buffer.from(at.privateKey(), 'base64url'), id: Buffer.from(id, 'base64url') })) expect(holds(everywhere, secret), what).toBe(false);
	});
}
