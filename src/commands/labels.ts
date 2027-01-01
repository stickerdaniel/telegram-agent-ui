import { kindOf } from '../core/render.ts';
import { type Attachment, type Publishable, type Readable, ShapeError } from '../core/types.ts';
import { FileRefused } from '../files/roots.ts';
import { type Label, labelImage, parseLabel, pictureOrderIssue } from '../label/index.ts';
import { FILE_LIMITS } from './config.ts';
import { Failed } from './result.ts';

const usage = (message: string) => new Failed({ error: 'usage', message });

export function labelsOf(texts: readonly string[] | undefined, attach: readonly Attachment[] = []): { labels?: Label[] } {
	if (texts === undefined) return {};
	if (texts.length !== attach.length) throw usage(`each file takes one label, in the order of the files: ${attach.length} files came with ${texts.length} labels`);
	const other = attach.find((file) => kindOf(file) !== 'photo');
	if (other) throw usage(`with labels every file is a picture, and ${other.path} is none`);
	const twice = attach.find((file, index) => attach.findIndex(({ path }) => path === file.path) !== index);
	if (twice) throw usage(`with labels each picture goes out once, and ${twice.path} is named twice`);
	return { labels: texts.map(parseLabel) };
}

export async function disordered(files: readonly Publishable[]): Promise<Extract<Readable, { kind: 'refused' }> | undefined> {
	const close = () => Promise.allSettled(files.map((file) => file.close()));
	try {
		const pictures: Uint8Array[] = [];
		for (const file of files) if (kindOf(file) === 'photo' && file.size <= FILE_LIMITS.cloud) pictures.push(await file.bytes());
		const reason = pictureOrderIssue(pictures);
		if (reason === undefined) return undefined;
		await close();
		return { kind: 'refused', code: 'shape', reason };
	} catch (error) {
		await close();
		if (error instanceof FileRefused) return error.refusal;
		throw error;
	}
}

export async function labelled(files: readonly Publishable[], labels: readonly Label[]): Promise<Readable> {
	const drawn: Publishable[] = [];
	try {
		for (const [index, file] of files.entries()) {
			const label = labels[index];
			if (!label) throw new Error(`unreachable: ${file.path} has no label`);
			if (file.size > FILE_LIMITS.cloud) return { kind: 'refused', code: 'shape', reason: `${file.path} has ${file.size} bytes, more than ${FILE_LIMITS.cloud}` };
			try {
				const bytes = await labelImage(await file.bytes(), label, { album: files.length > 1 });
				drawn.push({ path: file.path, type: 'image/png', size: bytes.length, bytes: async () => bytes, stream: () => new Blob([bytes]).stream(), close: async () => {} });
			} catch (error) {
				if (error instanceof FileRefused) return error.refusal;
				if (error instanceof ShapeError) return { kind: 'refused', code: 'shape', reason: `${file.path}: ${error.message}` };
				throw error;
			}
		}
		return { kind: 'ok', files: drawn };
	} finally {
		await Promise.allSettled(files.map((file) => file.close()));
	}
}
