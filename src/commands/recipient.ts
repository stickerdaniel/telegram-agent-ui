import { questionKey } from '../chat/create.ts';
import { LISTENER_KEY, listenerStatus, parseListener } from '../chat/listener.ts';
import { parseQuestion } from '../core/parse.ts';
import type { Sent } from '../core/types.ts';
import { projectOf } from '../files/project.ts';
import type { Config } from './config.ts';
import { Failed } from './result.ts';
import type { ChooseChat, Context, Session } from './session.ts';

export const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined => (record && Object.hasOwn(record, key) ? record[key] : undefined);

const refused = (message: string) => new Failed({ error: 'refused', code: 'chat', message });

export type Route = { project: string | null; sendsTo: { chat: number; name?: string; reason?: string } };

export async function routeOf(context: Pick<Context, 'cwd' | 'roots'>, config: Config): Promise<Route> {
	const directory = context.cwd ?? context.roots[0];
	const home = (reason: string): Route => ({ project: null, sendsTo: { chat: config.chat, reason } });
	if (directory === undefined) return home('the client names no file:// root, so no project is known: chat takes a name of chats');
	const project = await projectOf(directory);
	if (project === undefined) return home(`${directory} is in no git repository`);
	const name = own(config.projects, project);
	const chat = name === undefined ? undefined : own(config.chats, name);
	return { project, sendsTo: name !== undefined && chat !== undefined ? { chat, name } : { chat: config.chat } };
}

export type Recipient = { chat?: string; home?: boolean; topic?: number; ref?: string; versionOf?: string };

export function recipient(input: Recipient, context: Context, names?: string): ChooseChat {
	return async ({ config, store }) => {
		const named = input.chat !== undefined || input.home;
		const chat = (named ? undefined : await chatOfVersions(input, config, store)) ?? (await chosen(input, context, config, names));
		if (input.topic !== undefined && chat !== config.chat) throw refused(`topic ${input.topic} belongs to the home chat, and this goes to chat ${chat}: add --home, or leave out --topic. Nothing was sent`);
		return chat;
	};
}

async function chatOfVersions({ ref, versionOf }: Recipient, config: Config, store: Session['store']): Promise<number | undefined> {
	if (versionOf === undefined) return undefined;
	const known = [config.chat, ...Object.values(config.chats ?? {})];
	for (const version of [versionOf, ref]) {
		const chat = version !== undefined ? parseQuestion(await store.get(questionKey(version)))?.chat : undefined;
		if (chat !== undefined && known.includes(chat)) return chat;
	}
	return undefined;
}

async function chosen({ chat: name, home }: Recipient, context: Context, config: Config, names: string | undefined): Promise<number> {
	if (name !== undefined && home) throw new Failed({ error: 'usage', message: '--chat and --home exclude each other' });
	if (name !== undefined) {
		const chat = own(config.chats, name);
		if (chat === undefined) throw refused(`the config has no chat ${name}: chat add adds one`);
		return chat;
	}
	if (home) return config.chat;
	const others = Object.keys(config.chats ?? {});
	if (names !== undefined && others.length > 0) throw refused(`the home chat and each chat of chats can hold ${names}: add --chat ${others.join(' or --chat ')} or --home. Nothing changed`);
	return config.projects ? (await routeOf(context, config)).sendsTo.chat : config.chat;
}

export const chatOfQuestion =
	(ref: string): ChooseChat =>
	async ({ config, store }) =>
		parseQuestion(await store.get(questionKey(ref)))?.chat ?? config.chat;

export const chatOfMessage =
	(message: { ref: string } | { sent: Sent | undefined }): ChooseChat =>
	(found) => {
		if ('ref' in message) return chatOfQuestion(message.ref)(found);
		const { config } = found;
		const chat = message.sent?.chat;
		return chat !== undefined && Object.values(config.chats ?? {}).includes(chat) ? chat : config.chat;
	};

export async function requireHeard({ store, config, chatId }: Session): Promise<void> {
	const value = await store.get(LISTENER_KEY);
	if (!listenerStatus(value, Date.now()).alive) return;
	const heard = parseListener(value)?.chats ?? [config.chat];
	if (!heard.includes(chatId)) throw new Failed({ error: 'no-listener', message: `the running listener does not hear chat ${chatId}. Nothing was sent: restart telegram-agent-ui listen` });
}
