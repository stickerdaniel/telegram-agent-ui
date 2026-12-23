import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SecretSpec } from './form.ts';
import { decode, encode, SEAL_SCRIPT } from './seal.ts';

export const SPEC: SecretSpec = {
	title: 'GitHub password',
	reason: 'To rename the CI runner',
	asker: 'CI runners',
	fields: [
		{ name: 'password', label: 'Password', secret: true },
		{ name: 'code', label: '2FA code', optional: true, numeric: true },
	],
	minutes: 120,
};

type Seal = (form: { r: string; id: string; key: string }, text: string) => Promise<string>;

async function loadSeal(): Promise<Seal> {
	const dir = mkdtempSync(join(tmpdir(), 'tau-seal-'));
	try {
		writeFileSync(join(dir, 'seal.mjs'), SEAL_SCRIPT);
		return ((await import(join(dir, 'seal.mjs'))) as { seal: Seal }).seal;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
const seal = await loadSeal();

export const newSid = () => encode(crypto.getRandomValues(new Uint8Array(16)));

export function pageOf(r: string) {
	const request = JSON.parse(new TextDecoder().decode(decode(r))) as SecretSpec & { id: string; exp: number; key: string };
	const sealText = (text: string) => seal({ r, id: request.id, key: request.key }, text);
	return { r, request, sealText, sealed: (values: unknown) => sealText(JSON.stringify(values)) };
}
