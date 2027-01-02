export function upgraded(response: Response, protocol: string): Response {
	const upgrade: ResponseInit & { webSocket: unknown } = { status: 101, webSocket: 'webSocket' in response ? response.webSocket : undefined, headers: { 'Sec-WebSocket-Protocol': protocol } };
	return new Response(null, upgrade);
}

export function offered(request: Request, protocol: string): string | undefined {
	const [name, token, ...rest] = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((part) => part.trim());
	return request.headers.get('Upgrade')?.toLowerCase() === 'websocket' && name === protocol && rest.length === 0 ? token : undefined;
}

export async function sameSecret(given: string, expected: string): Promise<boolean> {
	const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
	const [a, b] = await Promise.all([digest(given), digest(expected)]);
	let difference = 0;
	for (let i = 0; i < a.length; i++) difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
	return difference === 0;
}

export async function readCapped(request: Request, limit: number): Promise<Uint8Array | undefined> {
	const declared = Number(request.headers.get('Content-Length') ?? '0');
	if (declared > limit) return undefined;
	const reader = request.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel();
			return undefined;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}
