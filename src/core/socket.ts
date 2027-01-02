export const SOCKET = { pause: 1_000, longestPause: 30_000, ping: 10_000, silent: 25_000 };

export type KeptSocket = { open(): boolean; send(text: string): void; close(): void };

export function keepSocket(options: { url: string; protocols: string[]; onOpen(): void; onMessage(text: string): void }): KeptSocket {
	let socket: WebSocket | undefined;
	let pause = SOCKET.pause;
	let heard = 0;
	let pinged = 0;
	let waiting: ReturnType<typeof setTimeout> | undefined;
	const open = () => socket?.readyState === WebSocket.OPEN;

	function drop(): void {
		const old = socket;
		socket = undefined;
		if (!old) return;
		old.onopen = old.onmessage = old.onclose = old.onerror = null;
		old.close();
	}
	function connect(): void {
		heard = pinged = Date.now();
		const current = new WebSocket(options.url, options.protocols);
		socket = current;
		current.onopen = () => {
			pause = SOCKET.pause;
			options.onOpen();
		};
		current.onmessage = ({ data }) => {
			heard = Date.now();
			options.onMessage(String(data));
		};
		current.onclose = reconnect;
	}
	function reconnect(): void {
		drop();
		waiting = setTimeout(connect, pause);
		pause = Math.min(pause * 2, SOCKET.longestPause);
	}
	const beat = setInterval(() => {
		const now = Date.now();
		if (!socket) return;
		if (now - heard > SOCKET.silent) reconnect();
		else if (now - pinged > SOCKET.ping && open()) {
			pinged = now;
			socket.send('ping');
		}
	}, 1_000);
	connect();

	return {
		open,
		send(text) {
			if (open()) socket?.send(text);
		},
		close() {
			clearInterval(beat);
			clearTimeout(waiting);
			drop();
		},
	};
}
