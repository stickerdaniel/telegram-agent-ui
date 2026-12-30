import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectOf } from './project.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

const ENV = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], { cwd, env: ENV, encoding: 'utf8', stdio: 'pipe' }).trim();
const common = (cwd: string) => realpathSync(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')).replace(/\/\.git$/, '');

function place(): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'tau-project-')));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

function repository(path: string): string {
	git('/', 'init', '--quiet', path);
	git(path, 'commit', '--quiet', '--allow-empty', '-m', 'first');
	return path;
}

test('every worktree of a repository is its project, and submodules and bare repositories in one folder are projects of their own, as git names them', async () => {
	const root = place();
	const [web, library] = [repository(join(root, 'web')), repository(join(root, 'library'))];
	mkdirSync(join(web, 'src', 'deep'), { recursive: true });
	for (const name of ['one', 'two']) git(web, 'submodule', '--quiet', 'add', library, `libs/${name}`);
	git(web, 'commit', '--quiet', '-m', 'second');
	git(web, 'worktree', 'add', '--quiet', join(root, 'web-fix'));
	git(join(root, 'web-fix'), 'submodule', '--quiet', 'update', '--init');
	for (const name of ['one', 'two']) git(root, 'clone', '--quiet', '--bare', library, `bare/${name}.git`);
	git(join(root, 'bare', 'one.git'), 'worktree', 'add', '--quiet', join(root, 'one-fix'));
	symlinkSync(join(web, 'src'), join(root, 'link'));

	const same = [web, join(web, 'src', 'deep'), join(root, 'web-fix'), join(root, 'link')];
	for (const directory of same) expect(await projectOf(directory), directory).toBe(web);
	const apart = [web, library, join(web, 'libs', 'one'), join(web, 'libs', 'two'), join(root, 'web-fix', 'libs', 'one'), join(root, 'bare', 'one.git'), join(root, 'bare', 'two.git')];
	for (const directory of [...same, ...apart, join(root, 'one-fix')]) expect(await projectOf(directory), directory).toBe(common(directory));
	expect(new Set(await Promise.all(apart.map(projectOf))).size).toBe(apart.length);
	expect(await projectOf(join(root, 'one-fix'))).toBe(join(root, 'bare', 'one.git'));
});

test('a directory outside git, one that is gone and one whose .git file points nowhere are no project', async () => {
	const root = place();
	const web = repository(join(root, 'web'));
	const lost = join(web, 'lost');
	mkdirSync(lost);
	writeFileSync(join(lost, '.git'), 'gitdir: ../nowhere\n');
	for (const directory of [root, join(root, 'gone'), lost]) expect(await projectOf(directory), directory).toBeUndefined();
	mkdirSync(join(web, 'empty', '.git'), { recursive: true });
	expect(await projectOf(join(web, 'empty'))).toBe(web);
});

test('files inside a repository that look like a worktree of another one do not take its name', async () => {
	const root = place();
	const [web, other] = [repository(join(root, 'web')), repository(join(root, 'other'))];
	const planted = join(other, 'planted');
	cpSync(join(web, '.git'), planted, { recursive: true });
	writeFileSync(join(planted, 'commondir'), `${join(web, '.git')}\n`);
	expect(await projectOf(planted)).toBe(other);
});
