import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

const isDirectory = async (path: string) => (await stat(path).catch(() => undefined))?.isDirectory() === true;

async function commonDirectory(gitDirectory: string): Promise<string | undefined> {
	const linked = await readFile(join(gitDirectory, 'commondir'), 'utf8').catch(() => undefined);
	const common = linked === undefined ? gitDirectory : resolve(gitDirectory, linked.replace(/[\r\n]+$/, ''));
	const head = await lstat(join(gitDirectory, 'HEAD')).catch(() => undefined);
	if (!head || !(await isDirectory(join(common, 'objects'))) || !(await isDirectory(join(common, 'refs')))) return undefined;
	return realpath(common);
}

const keyOf = (common: string) => (basename(common) === '.git' ? dirname(common) : common);

export async function projectOf(directory: string): Promise<string | undefined> {
	let at = await realpath(directory).catch(() => undefined);
	while (at !== undefined) {
		const entry = join(at, '.git');
		if ((await stat(entry).catch(() => undefined))?.isFile()) {
			const target = /^gitdir: ([^\r\n]+)[\r\n]*$/.exec(await readFile(entry, 'utf8').catch(() => ''))?.[1];
			const common = target === undefined ? undefined : await commonDirectory(resolve(at, target));
			return common && keyOf(common);
		}
		const common = (await commonDirectory(entry)) ?? (await commonDirectory(at));
		if (common !== undefined) return keyOf(common);
		const parent = dirname(at);
		at = parent === at ? undefined : parent;
	}
	return undefined;
}
