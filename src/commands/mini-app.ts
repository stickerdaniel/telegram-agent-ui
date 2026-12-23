import { within } from '../chat/calls.ts';
import { isRecord } from '../core/check.ts';
import { isGroup } from '../core/people.ts';
import type { Transport } from '../telegram/fetch.ts';
import type { Config } from './config.ts';

const GET_ME_WAIT = 5_000;

export type MiniApp = { miniApp: boolean | null; next?: string };

export async function miniAppOf(call: Transport, config: Config, origin: string, moved = false): Promise<MiniApp | undefined> {
	if (!isGroup(config.chat)) return undefined;
	const me = await within(
		call({ method: 'getMe', payload: {} }).catch(() => undefined),
		GET_ME_WAIT,
		undefined,
	);
	const bot = me && 'ok' in me && me.ok && isRecord(me.result) ? me.result : undefined;
	const miniApp = bot ? bot.has_main_web_app === true : null;
	if (miniApp && !moved) return { miniApp };
	return { miniApp, next: `Views open from the group once a person sets the Mini App in @BotFather: /mybots, @${config.bot.username}, Bot Settings, Configure Mini App, Enable Mini App, then send ${origin}` };
}
