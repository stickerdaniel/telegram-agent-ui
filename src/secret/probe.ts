import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Server, Socket } from 'node:net';
import { join } from 'node:path';

const dir = process.env.SECRET_PROBE ?? '';
const { from, to }: { from: string; to: string } = JSON.parse(readFileSync(join(dir, 'origin.json'), 'utf8'));

const clock = Date.now.bind(Date);
const ahead = join(dir, 'ahead');
Date.now = () => clock() + (existsSync(ahead) ? Number(readFileSync(ahead, 'utf8')) : 0);

const request = globalThis.fetch;
const moved = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
	const url = input instanceof Request ? input.url : String(input);
	if (!url.startsWith(from)) return request(input, init);
	const target = `${to}${url.slice(from.length)}`;
	return input instanceof Request ? request(new Request(target, input)) : request(target, init);
};
globalThis.fetch = Object.assign(moved, request);

if (typeof WebSocket !== 'undefined') {
	const Real = WebSocket;
	globalThis.WebSocket = class extends Real {
		constructor(url: string | URL, protocols?: string[]) {
			super(String(url).replace(from.replace('http', 'ws'), to.replace('http', 'ws')), protocols);
		}
	} as typeof WebSocket;
}

if (/secret[\\/]holder\.[jt]s$/.test(process.argv[1] ?? '')) {
	writeFileSync(join(dir, 'pid'), String(process.pid));
	const { listen } = Server.prototype;
	Object.defineProperty(Server.prototype, 'listen', {
		value(this: Server, ...args: unknown[]) {
			writeFileSync(join(dir, 'socket'), String(args[0]));
			return Reflect.apply(listen, this, args);
		},
	});
	const { emit } = Socket.prototype;
	Object.defineProperty(Socket.prototype, 'emit', {
		value(this: Socket, ...args: unknown[]) {
			const handled: unknown = Reflect.apply(emit, this, args);
			if (args[0] === 'data' && String(args[1]).includes('"act":"wait"')) writeFileSync(join(dir, 'waited'), '.');
			return handled;
		},
	});
	const { subtle } = crypto;
	const curve = { name: 'ECDH', namedCurve: 'P-256' };
	const generate = subtle.generateKey.bind(subtle);
	Object.defineProperty(subtle, 'generateKey', {
		value: async () => {
			const pair = await generate(curve, true, ['deriveBits']);
			const jwk = await subtle.exportKey('jwk', pair.privateKey);
			writeFileSync(join(dir, 'key'), jwk.d ?? '');
			return { publicKey: pair.publicKey, privateKey: await subtle.importKey('jwk', jwk, curve, false, ['deriveBits']) };
		},
	});
}
