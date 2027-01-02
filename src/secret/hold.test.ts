import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askHold, holdRoot, openHold } from './hold.ts';

const LIFE = 60_000;
const VALUES = { password: ' pässwörd "\\ 密码 🔑 '.repeat(400) };
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function folder(): string {
	const dir = mkdtempSync(join(tmpdir(), 'ts-'));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

async function held() {
	const root = folder();
	const hold = await openHold(root);
	cleanups.push(hold.close);
	const until = Date.now() + LIFE;
	const standing = async (act: 'run' | 'wait' | 'forget', id = hold.id) => {
		const asked = await askHold(root, id, act, act === 'wait' ? { patience: 2_000, signal: new AbortController().signal } : undefined);
		await asked?.release();
		return asked?.standing;
	};
	return { root, hold, until, standing, keep: (end = until) => hold.keep(VALUES, end), socket: join(root, readdirSync(root)[0] ?? '') };
}

test('gives the values to who knows the id, as often as asked, and only this user reaches the socket', async () => {
	const { hold, keep, socket, standing, until } = await held();
	expect(await standing('run')).toEqual({ status: 'waiting' });
	keep();
	for (const _ of [1, 2]) expect(await standing('run')).toEqual({ status: 'received', fields: ['password'], expiresAt: until, values: VALUES });
	expect(statSync(socket).mode & 0o777).toBe(0o600);
	expect(Buffer.from(hold.id, 'base64url')).toHaveLength(16);
	expect(socket).not.toContain(hold.id);
});

test('gives nothing to who found the socket without the id', async () => {
	const { keep, socket, standing } = await held();
	keep();
	const other = 'A'.repeat(22);
	for (const line of [{ id: other, act: 'run' }, { act: 'run' }, { id: other, act: 'forget' }, 'no request']) {
		const answer = await new Promise<string>((resolve) => {
			let text = '';
			const client = connect(socket, () => void client.write(`${JSON.stringify(line)}\n`));
			client.on('data', (chunk) => (text += String(chunk))).on('close', () => resolve(text));
		});
		expect(answer).toBe('');
	}
	expect((await standing('run'))?.status).toBe('received');
});

test('wait is told of the values without getting them, and of an end without values', async () => {
	const { keep, standing, until } = await held();
	const waits = [standing('wait'), standing('wait')];
	await Bun.sleep(50);
	keep();
	const told = { status: 'received' as const, fields: ['password'], expiresAt: until };
	expect(await Promise.all([...waits, standing('wait')])).toEqual([told, told, told]);
	const other = await held();
	const wait = other.standing('wait');
	await Bun.sleep(50);
	other.hold.end({ status: 'expired' });
	expect(await wait).toEqual({ status: 'expired' });
	await other.hold.ended;
	expect(await other.standing('wait')).toBeUndefined();
});

test('while one command runs, another gets busy and forget still ends the hold', async () => {
	const { root, hold, keep, standing } = await held();
	keep();
	const first = await askHold(root, hold.id, 'run');
	expect(await standing('run')).toEqual({ status: 'busy' });
	await first?.release();
	const second = await askHold(root, hold.id, 'run');
	expect(second?.standing.status).toBe('received');
	expect(await standing('forget')).toEqual({ status: 'cancelled' });
	await hold.ended;
	expect(await standing('run')).toBeUndefined();
});

test('ends by itself at its time, and its socket is gone', async () => {
	const { root, hold, keep, standing } = await held();
	keep(Date.now() + 300);
	expect((await standing('run'))?.status).toBe('received');
	await hold.ended;
	expect(await standing('run')).toBeUndefined();
	expect(readdirSync(root)).toEqual([]);
});

test('values that come after a forget are not held', async () => {
	const { hold, keep, standing } = await held();
	expect(await standing('forget')).toEqual({ status: 'cancelled' });
	expect(hold.forgotten.aborted).toBe(true);
	expect(keep()).toBe(false);
	await hold.ended;
});

test.skipIf(process.platform !== 'linux')('the sockets lie in a folder of the runtime directory that only this user can enter', () => {
	const base = folder();
	const root = join(base, 'telegram-agent-ui');
	mkdirSync(root);
	chmodSync(root, 0o755);
	expect(holdRoot({ XDG_RUNTIME_DIR: base })).toEqual({ ok: true, root });
	expect(statSync(root).mode & 0o777).toBe(0o700);
	const linked = folder();
	symlinkSync(root, join(linked, 'telegram-agent-ui'));
	for (const dir of [undefined, '', 'run', linked, `/${'x'.repeat(80)}`]) expect(holdRoot({ XDG_RUNTIME_DIR: dir })).toEqual({ ok: false, reason: expect.any(String) as never });
});
