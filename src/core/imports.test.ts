import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const sources = [...readdirSync(join(root, 'core')).map((name) => `core/${name}`), 'chat/create.ts', 'chat/calls.ts', 'chat/listener.ts', 'index.ts', 'store/memory.ts'].filter(
	(path) => path.endsWith('.ts') && !path.endsWith('.test.ts'),
);

function imports(source: string): { specifier: string; typeOnly: boolean }[] {
	const found: { specifier: string; typeOnly: boolean }[] = [];
	const statements = /^\s*(import|export)\b(\s+type\b)?[^;]*?\bfrom\s*(['"])([^'"]+)\3/gms;
	const bare = [/^\s*import\s*(['"])([^'"]+)\1/gm, /\b(?:import|require)\s*\(\s*(['"])([^'"]+)\1/g];
	for (const match of source.matchAll(statements)) found.push({ specifier: match[4] ?? '', typeOnly: match[1] === 'import' && match[2] !== undefined });
	for (const pattern of bare) for (const match of source.matchAll(pattern)) found.push({ specifier: match[2] ?? '', typeOnly: false });
	return found;
}

const allowed = ({ specifier, typeOnly }: { specifier: string; typeOnly: boolean }) => specifier.startsWith('./') || specifier.startsWith('../core/') || (specifier === '@grammyjs/types' && typeOnly);

test('the matcher finds every form of import', () => {
	const sample = [
		`import { a } from './a.ts';`,
		`import type { B } from "@grammyjs/types";`,
		`import fs from "node:fs";`,
		`import 'node:process';`,
		`import "node:crypto";`,
		`export * from 'node:path';`,
		`const x = await import("node:os");`,
		`const y = require('node:util');`,
	].join('\n');
	expect(imports(sample)).toEqual([
		{ specifier: './a.ts', typeOnly: false },
		{ specifier: '@grammyjs/types', typeOnly: true },
		{ specifier: 'node:fs', typeOnly: false },
		{ specifier: 'node:path', typeOnly: false },
		{ specifier: 'node:process', typeOnly: false },
		{ specifier: 'node:crypto', typeOnly: false },
		{ specifier: 'node:os', typeOnly: false },
		{ specifier: 'node:util', typeOnly: false },
	]);
	expect(imports(sample).filter(allowed).map((found) => found.specifier)).toEqual(['./a.ts', '@grammyjs/types']);
});

test('./view/handler and ./worker import nothing but their own files, the core, the view host and the secret relay', () => {
	const view = ['view/handler.ts', 'view/launch.ts', 'view/media.ts', 'view/shell.ts', 'view/stored.ts', 'view/theme.ts', 'view/http.ts', 'secret/deferred.ts', 'secret/form.ts', 'secret/host.ts', 'secret/page.ts', 'secret/relay.ts', 'secret/seal.ts', 'secret/session.ts', 'worker/index.ts'];
	const host = ({ specifier }: { specifier: string }) => specifier.startsWith('./') || specifier.startsWith('../core/') || specifier.startsWith('../view/') || specifier.startsWith('../secret/');
	for (const path of view) {
		const source = readFileSync(join(root, path), 'utf8');
		expect(imports(source).filter((found) => !host(found)).map((found) => `${path}: ${found.specifier}`)).toEqual([]);
		expect(source).not.toMatch(/\b(?:process\.|Buffer\b|__dirname|import\.meta\.(?:dir|path|url))/);
	}
});

test('the core, createChat and memoryStore import nothing but their own files and grammY types', () => {
	expect(sources.length).toBeGreaterThan(11);
	for (const path of sources) {
		const source = readFileSync(join(root, path), 'utf8');
		expect(imports(source).filter((found) => !allowed(found)).map((found) => `${path}: ${found.specifier}`)).toEqual([]);
		expect(source).not.toMatch(/\b(?:process\.|Buffer\b|__dirname|import\.meta\.(?:dir|path))/);
	}
});

test('only ./label, ./commands and ./mcp reach the renderer of labels, and none loads it before the first label', () => {
	const manifest: { exports: Record<string, { bun: string }> } = JSON.parse(readFileSync(join(root, '..', 'package.json'), 'utf8'));
	const transpiler = new Bun.Transpiler({ loader: 'ts' });
	const reaches = (entry: string, kinds: readonly string[]) => {
		const files = new Set([join(root, '..', entry)]);
		for (const path of files) {
			for (const { kind, path: specifier } of transpiler.scanImports(readFileSync(path, 'utf8'))) {
				if (!kinds.includes(kind)) continue;
				if (specifier.startsWith('@resvg/')) return true;
				if (specifier.startsWith('.')) files.add(join(path, '..', specifier));
			}
		}
		return false;
	};
	const entries = Object.entries(manifest.exports);
	const reaching = (kinds: string[]) => entries.filter(([, { bun }]) => reaches(bun, kinds)).map(([name]) => name);
	expect(reaching(['import-statement', 'dynamic-import', 'require-call'])).toEqual(['./label', './commands', './mcp']);
	expect(reaching(['import-statement', 'require-call'])).toEqual([]);
});
