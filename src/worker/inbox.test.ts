import { expect, setSystemTime, test } from 'bun:test';
import { memoryStorage } from '../view/fixtures.ts';
import { ChoiceInbox, inboxStorage } from './inbox.ts';

Object.assign(globalThis, { WebSocketRequestResponsePair: class {} });

test('the comment of an expired pick leaves the inbox, and the other stays listed while KV refuses to list', async () => {
	const kept = new Map<string, unknown>();
	const alarms: number[] = [];
	const inbox = new ChoiceInbox({
		storage: {
			get: async (key) => kept.get(key),
			put: async (key, value) => void kept.set(key, value),
			delete: async (key) => kept.delete(key),
			list: async ({ prefix }) => new Map([...kept].filter(([key]) => key.startsWith(prefix))),
			getAlarm: async () => alarms.at(-1) ?? null,
			setAlarm: async (at) => void alarms.push(at),
		},
		acceptWebSocket: () => {},
		getWebSockets: () => [],
		setWebSocketAutoResponse: () => {},
	});
	const kv = { ...memoryStorage().storage, list: () => Promise.reject(new Error('KV list() limit exceeded for the day.')) };
	const storage = inboxStorage(kv, (request) => inbox.fetch(request));
	const start = Date.now();
	try {
		await storage.put('a:v:late:1', new TextEncoder().encode('later'), { expiresAt: start + 2_000 });
		await storage.put('a:v:soon:1', new TextEncoder().encode('sooner'), { expiresAt: start + 1_000 });
		expect(alarms.splice(0)).toEqual([start + 2_000, start + 1_000]);
		setSystemTime(new Date(start + 1_000));
		await inbox.alarm();
		expect([...kept.keys()]).toEqual(['a:v:late:1']);
		expect(alarms).toEqual([start + 2_000]);
		expect(await storage.list('a:v:')).toEqual(['a:v:late:1']);
	} finally {
		setSystemTime();
	}
});
