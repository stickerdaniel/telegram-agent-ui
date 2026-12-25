const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;
const INFO = 'telegram-agent-ui/secret/v1';
const POINT_BYTES = 65;
const NONCE_BYTES = 12;

export const VALUE_LENGTH = 4_000;

export type SealedFor = { r: string; id: string };

export const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

export function encode(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function decode(text: string): Uint8Array<ArrayBuffer> {
	if (!/^[\w-]*$/.test(text)) throw new Error('not base64url');
	return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
}

export const sha256 = async (bytes: Uint8Array<ArrayBuffer>) => encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));

export async function newKeys(): Promise<{ privateKey: CryptoKey; key: string }> {
	const { privateKey, publicKey } = await crypto.subtle.generateKey(CURVE, false, ['deriveBits']);
	return { privateKey, key: encode(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey))) };
}

export async function open(privateKey: CryptoKey, form: SealedFor, sealed: string): Promise<string> {
	const bytes = decode(sealed);
	const other = await crypto.subtle.importKey('raw', bytes.slice(0, POINT_BYTES), CURVE, false, []);
	const shared = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, privateKey, 256), 'HKDF', false, ['deriveKey']);
	const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: decode(form.id), info: utf8(INFO) }, shared, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
	const iv = bytes.slice(POINT_BYTES, POINT_BYTES + NONCE_BYTES);
	return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(form.r) }, key, bytes.slice(POINT_BYTES + NONCE_BYTES)));
}

export const SEAL_SCRIPT = String.raw`
const CURVE = ${JSON.stringify(CURVE)};
export const VALUE_LENGTH = ${VALUE_LENGTH};
export const utf8 = (text) => new TextEncoder().encode(text);

export function encode(bytes) {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function decode(text) {
	if (!/^[\w-]*$/.test(text)) throw new Error('not base64url');
	return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
}

export const sha256 = async (bytes) => encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));

export async function seal(form, text) {
	const own = await crypto.subtle.generateKey(CURVE, false, ['deriveBits']);
	const other = await crypto.subtle.importKey('raw', decode(form.key), CURVE, false, []);
	const shared = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, own.privateKey, 256), 'HKDF', false, ['deriveKey']);
	const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: decode(form.id), info: utf8(${JSON.stringify(INFO)}) }, shared, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
	const iv = crypto.getRandomValues(new Uint8Array(${NONCE_BYTES}));
	const point = new Uint8Array(await crypto.subtle.exportKey('raw', own.publicKey));
	const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(form.r) }, key, utf8(text)));
	const sealed = new Uint8Array(point.length + iv.length + data.length);
	sealed.set(point);
	sealed.set(iv, point.length);
	sealed.set(data, point.length + iv.length);
	return encode(sealed);
}
`;
