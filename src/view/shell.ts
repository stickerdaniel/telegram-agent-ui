import type { Labels } from '../core/types.ts';
import { ENLARGE_PICTURES, NAVIGATION_KEY, PAGE_BRIDGE, PAGE_BRIDGE_HASH, PAGE_LINKS, PAGE_LINKS_HASH, PAGE_STORAGE, TAB_VIDEOS } from './bridge.ts';
import { PAGE_SANDBOX } from './frame.ts';
import { MEDIA_URL_LIFE, PLACEHOLDER_SVG } from './media.ts';
import { CHOICE_LIMITS } from './stored.ts';
import type { CssVars } from './theme.ts';

export const LATE_KEY = { window: 10_000, pause: 1_000 } as const;
export const STORED = { slide: 200, morph: 240, close: 160, left: 1_500 } as const;
export const AWAY = 1_000;
const CHECK = 16;
export const REQUEST = { shown: 300, deadline: 20_000 } as const;
const LONGEST_TIMER = 2 ** 31 - 1;

const VARIABLES: readonly [name: string, telegram: string | undefined, light: string, dark: string][] = [
	['background', 'bg-color', 'oklch(1 0 0)', 'oklch(0.145 0 0)'],
	['foreground', 'text-color', 'oklch(0.145 0 0)', 'oklch(0.985 0 0)'],
	['card', 'section-bg-color', 'oklch(1 0 0)', 'oklch(0.205 0 0)'],
	['card-foreground', 'text-color', 'oklch(0.145 0 0)', 'oklch(0.985 0 0)'],
	['popover', 'section-bg-color', 'oklch(1 0 0)', 'oklch(0.205 0 0)'],
	['popover-foreground', 'text-color', 'oklch(0.145 0 0)', 'oklch(0.985 0 0)'],
	['primary', 'button-color', 'oklch(0.205 0 0)', 'oklch(0.922 0 0)'],
	['primary-foreground', 'button-text-color', 'oklch(0.985 0 0)', 'oklch(0.205 0 0)'],
	['secondary', 'secondary-bg-color', 'oklch(0.97 0 0)', 'oklch(0.269 0 0)'],
	['secondary-foreground', 'text-color', 'oklch(0.205 0 0)', 'oklch(0.985 0 0)'],
	['muted', 'secondary-bg-color', 'oklch(0.97 0 0)', 'oklch(0.269 0 0)'],
	['muted-foreground', 'hint-color', 'oklch(0.556 0 0)', 'oklch(0.708 0 0)'],
	['accent', 'secondary-bg-color', 'oklch(0.97 0 0)', 'oklch(0.269 0 0)'],
	['accent-foreground', 'accent-text-color', 'oklch(0.205 0 0)', 'oklch(0.985 0 0)'],
	['destructive', 'destructive-text-color', 'oklch(0.577 0.245 27.325)', 'oklch(0.704 0.191 22.216)'],
	['border', 'section-separator-color', 'oklch(0.922 0 0)', 'oklch(1 0 0 / 10%)'],
	['input', 'section-separator-color', 'oklch(0.922 0 0)', 'oklch(1 0 0 / 15%)'],
	['ring', 'link-color', 'oklch(0.708 0 0)', 'oklch(0.556 0 0)'],
	['radius', undefined, '0.625rem', '0.625rem'],
	['chart-1', undefined, 'oklch(0.646 0.222 41.116)', 'oklch(0.488 0.243 264.376)'],
	['chart-2', undefined, 'oklch(0.6 0.118 184.704)', 'oklch(0.696 0.17 162.48)'],
	['chart-3', undefined, 'oklch(0.398 0.07 227.392)', 'oklch(0.769 0.188 70.08)'],
	['chart-4', undefined, 'oklch(0.828 0.189 84.429)', 'oklch(0.627 0.265 303.9)'],
	['chart-5', undefined, 'oklch(0.769 0.188 70.08)', 'oklch(0.645 0.246 16.439)'],
];

const THEME_VARIABLES = VARIABLES.map(([name]) => name);

export const declarations = (scheme: 'light' | 'dark') =>
	VARIABLES.map(([name, telegram, light, dark]) => {
		const fixed = scheme === 'light' ? light : dark;
		return `--${name}: ${telegram ? `var(--tg-theme-${telegram}, ${fixed})` : fixed};`;
	}).join(' ');

const STYLE = `
:root { ${declarations('light')} color-scheme: light;
	--choice-primary: light-dark(#1b8fcd, #3b6ec1);
	--choice-success: light-dark(#32983d, #319e31);
	--choice-neutral: light-dark(var(--tg-theme-secondary-bg-color, #f1f1f6), #362e39);
	--choice-on-primary: #fff;
	--choice-on-success: #fff;
	--choice-open: color-mix(in srgb, var(--choice-primary) 18%, var(--background));
}
:root.dark { ${declarations('dark')} color-scheme: dark; --choice-open: color-mix(in srgb, var(--choice-primary) 54%, var(--background)); }
html, body { margin: 0; height: 100%; }
body { background: var(--background); color: var(--foreground); font: 16px/1.5 system-ui, -apple-system, sans-serif; }
#view, #view-large[open] { display: flex; flex-direction: column; box-sizing: border-box; height: 100%; padding: calc(var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px)) calc(var(--tg-safe-area-inset-right, 0px) + var(--tg-content-safe-area-inset-right, 0px)) calc(var(--tg-safe-area-inset-bottom, 0px) + var(--tg-content-safe-area-inset-bottom, 0px)) calc(var(--tg-safe-area-inset-left, 0px) + var(--tg-content-safe-area-inset-left, 0px)); }
.title { flex: none; margin: 12px 16px 0; font-size: 18px; line-height: 1.3; }
.context { overflow-wrap: anywhere; }
.context :is(p, ul, ol, blockquote, pre, table, details, h1, h2, h3, h4, h5, h6) { margin: 8px 0; }
.context :is(ul, ol) { padding-left: 22px; }
.context :is(h1, h2, h3, h4, h5, h6) { font-size: 17px; line-height: 22px; }
.context blockquote { padding: 4px 10px; border-left: 3px solid var(--choice-primary); border-radius: 5px; background: color-mix(in srgb, var(--choice-primary) 14%, transparent); }
.context .link { color: color-mix(in srgb, var(--choice-primary) 70%, var(--secondary-foreground)); text-decoration: none; }
.context pre { padding: 8px 10px; border-radius: 8px; background: color-mix(in srgb, var(--choice-primary) 14%, transparent); }
.context table { border-collapse: collapse; }
.context :is(th, td) { padding: 4px 10px; border: 1px solid color-mix(in srgb, var(--secondary-foreground) 24%, transparent); text-align: left; }
.context th { text-align: center; }
.context li > :is(p, ul, ol) { margin: 0; }
.task { margin-left: -18px; list-style: none; }
sub, sup { line-height: 0; }
.context hr { border: 0; border-top: 1px solid color-mix(in srgb, var(--secondary-foreground) 24%, transparent); }
.context mark { background: color-mix(in srgb, #f7c948 45%, transparent); color: inherit; }
.context :is(blockquote, details, li) > :first-child { margin-top: 0; }
.context :is(blockquote, details, li) > :last-child { margin-bottom: 0; }
.context > :first-child { margin-top: 0; }
.context > :last-child { margin-bottom: 0; }
.context .plain { white-space: pre-wrap; }
#tabs { --tab-inset: 12px; container-type: inline-size; flex: none; display: flex; gap: 6px; padding: var(--tab-inset); scroll-padding-inline: var(--tab-inset); overflow-x: auto; scrollbar-width: none; }
#tabs::-webkit-scrollbar { display: none; }
#tabs button { flex: none; display: inline-flex; align-items: center; gap: 8px; min-width: 40px; min-height: 40px; padding: 0 16px; justify-content: center; border: 0; border-radius: 20px; background: transparent; color: var(--foreground); font: 500 15px/1 system-ui, -apple-system, sans-serif; cursor: pointer; }
#tabs button[aria-selected="true"] { background: var(--choice-open); }
#tabs button[aria-selected="true"][data-chosen] { background: var(--choice-success); color: var(--choice-on-success); }
#tabs button[data-chosen]::after { content: ''; flex: none; width: 8px; height: 4px; border: solid var(--choice-success); border-width: 0 0 2px 2px; transform: translateY(-1px) rotate(-45deg); }
#tabs button[aria-selected="true"][data-chosen]::after { border-color: var(--choice-on-success); }
#tabs button[data-chosen] { max-width: 100cqw; }
#tabs button[data-chosen] span { min-width: 0; padding-block: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#tabs b { flex: none; min-width: 24px; height: 24px; display: grid; place-items: center; border-radius: 50%; background: var(--choice-neutral); color: var(--foreground); font-size: 14px; font-weight: 700; }
#tabs button[data-recommended] b { background: var(--choice-primary); color: var(--choice-on-primary); }
#tabs button.lead { padding-inline-start: 8px; }
#tabs [role="tablist"] { flex: none; display: flex; gap: 6px; }
#actions :focus-visible, #view-large button:focus-visible, #tabs button:focus-visible, #ask:focus-visible, .link:focus-visible, :is(.notice, .hint, .state) button:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
#question { flex: none; margin: 12px 12px 0; padding: 11px 10px 11px 16px; border-radius: 20px; background: var(--secondary); color: var(--secondary-foreground); font-size: 15px; line-height: 22px; }
#question + #stage { margin-top: 12px; }
#question:focus { outline: none; }
.fold { --end: 44px; box-sizing: border-box; height: calc(var(--end) + 3px); margin-top: -3px; padding-top: 3px; overflow: hidden; cursor: pointer; transition: height 200ms cubic-bezier(0.23, 1, 0.32, 1); }
.fold .context { color: color-mix(in srgb, var(--secondary-foreground) 72%, transparent); transition: color 200ms ease; -webkit-mask: linear-gradient(#000 0 0) 0 0 / 100% calc(var(--end) - 22px) no-repeat, linear-gradient(to left, transparent, #000 56px) 0 calc(var(--end) - 22px) / 100% 22px no-repeat; mask: linear-gradient(#000 0 0) 0 0 / 100% calc(var(--end) - 22px) no-repeat, linear-gradient(to left, transparent, #000 56px) 0 calc(var(--end) - 22px) / 100% 22px no-repeat; }
.open .fold { --room: calc(100vh - var(--tg-safe-area-inset-top, 0px) - var(--tg-content-safe-area-inset-top, 0px) - var(--tg-safe-area-inset-bottom, 0px) - var(--tg-content-safe-area-inset-bottom, 0px)); height: auto; max-height: max(69px, min(calc(var(--room) / 2), calc(var(--room) - 230px))); overflow-x: hidden; overflow-y: auto; }
.open .fold, .closing .fold { cursor: auto; }
.open .fold .context, .closing .fold .context, .whole .fold .context { color: inherit; -webkit-mask: none; mask: none; }
#question pre { overflow-x: auto; }
.whole .fold { height: auto; cursor: auto; }
.whole #ask { display: none; }
#ask { float: right; position: relative; z-index: 1; display: grid; place-items: center; width: 28px; height: 28px; margin: -3px 0 -3px 10px; padding: 0; border: 0; border-radius: 50%; background: color-mix(in srgb, var(--secondary-foreground) 8%, var(--secondary)); color: var(--muted-foreground); cursor: pointer; -webkit-tap-highlight-color: transparent; transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1); }
#ask::after { content: ""; position: absolute; inset: -8px; }
.open #ask { position: sticky; top: -3px; }
#ask:active { transform: scale(0.94); }
#ask svg { display: block; transition: transform 200ms cubic-bezier(0.23, 1, 0.32, 1); }
#ask[aria-expanded="true"] svg { transform: rotate(180deg); }
@media (prefers-reduced-motion: reduce) { #ask, #ask svg, .fold .context { transition: none; } }
#stage { flex: 1; min-height: 0; position: relative; display: flex; flex-direction: column; }
#panels { flex: 1; min-height: 0; display: flex; overflow-x: auto; overflow-y: hidden; scroll-snap-type: x mandatory; overscroll-behavior-x: contain; scrollbar-width: none; }
#panels::-webkit-scrollbar { display: none; }
.panel { flex: 0 0 100%; min-width: 0; box-sizing: border-box; overflow-y: auto; scroll-snap-align: start; scroll-snap-stop: always; padding: 0 16px 16px; }
.panel.page { display: flex; padding: 0; overflow: hidden; }
.panel.page iframe { flex: 1; width: 100%; height: 100%; border: 0; background: var(--background); }
.markdown { overflow-wrap: anywhere; }
.markdown img { max-width: 100%; height: auto; border-radius: calc(var(--radius) - 2px); }
pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; }
.markdown pre { padding: 12px; overflow-x: auto; border-radius: var(--radius); background: var(--muted); }
.markdown :not(pre) > code { padding: 1px 5px; border-radius: 4px; background: var(--muted); }
.markdown blockquote { margin: 0; padding-left: 12px; border-left: 3px solid var(--border); color: var(--muted-foreground); }
.wide { overflow-x: auto; }
.markdown table { border-collapse: collapse; }
.markdown th, .markdown td { padding: 6px 10px; border: 1px solid var(--border); text-align: left; }
:is(th, td).left { text-align: left; }
:is(th, td).center { text-align: center; }
:is(th, td).right { text-align: right; }
summary { cursor: pointer; }
.markdown hr { border: 0; border-top: 1px solid var(--border); }
.link { color: var(--ring); text-decoration: underline; cursor: pointer; }
.muted { color: var(--muted-foreground); }
.diff { display: grid; grid-template-columns: minmax(100%, max-content); margin: 12px -16px 0; overflow-x: auto; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre; }
.diff > div { padding: 0 16px; }
.add { background: color-mix(in srgb, var(--chart-2) 18%, transparent); }
.del { background: color-mix(in srgb, var(--destructive) 18%, transparent); }
.hunk { color: var(--muted-foreground); background: var(--muted); }
.meta { font-weight: 600; }
.gallery { display: grid; gap: 20px; padding-top: 4px; }
.gallery figure { margin: 0; }
.gallery img, .gallery video { display: block; width: 100%; height: auto; max-height: 70vh; object-fit: contain; border-radius: var(--radius); background: var(--muted); }
.gallery figcaption { margin-top: 6px; color: var(--muted-foreground); font-size: 14px; overflow-wrap: anywhere; }
#picks { flex: none; max-height: 30%; overflow-y: auto; padding: 8px 16px 4px; font-size: 14px; line-height: 20px; overflow-wrap: anywhere; }
#picks p { margin: 0 0 4px; }
.hint, .notice { flex: none; margin: 0; padding: 8px 16px 12px; color: var(--muted-foreground); font-size: 13px; text-align: center; overflow-wrap: anywhere; }
.hint[hidden], .notice[hidden] { display: none; }
.notice .link { font-size: 15px; }
:is(.notice, .hint, .state) button { display: block; min-height: 40px; margin: 8px auto 0; padding: 0 16px; border: 0; border-radius: 20px; background: var(--choice-neutral); color: var(--foreground); font: 600 15px/1.2 system-ui, -apple-system, sans-serif; cursor: pointer; }
#actions { flex: none; padding: 10px 12px 12px; background: var(--background); }
#actions [hidden] { display: none; }
.action-row { display: flex; gap: 8px; }
.action-row button { flex: 1; min-height: 44px; border: 0; border-radius: 999px; padding: 8px; background: var(--choice-neutral); color: var(--foreground); font: 600 15px/1.2 system-ui, -apple-system, sans-serif; cursor: pointer; }
.action-row .confirm { background: var(--choice-success); color: var(--choice-on-success); }
.action-row button:disabled { opacity: .55; cursor: default; }
#actions textarea { box-sizing: border-box; width: 100%; min-height: 72px; margin-bottom: 8px; padding: 8px 10px; border: 1px solid var(--input); border-radius: 12px; background: var(--secondary); color: var(--foreground); font: inherit; resize: vertical; }
#actions p { margin: 0; overflow-wrap: anywhere; }
.own { flex: 1; min-width: 0; position: relative; z-index: 1; display: flex; align-items: center; justify-content: center; gap: 11px; box-sizing: border-box; min-height: 44px; padding: 8px; border-radius: 22px; background: color-mix(in srgb, var(--choice-success) 34%, var(--background)); font: 600 15px/1.2 system-ui, -apple-system, sans-serif; }
.own::before { content: ''; flex: none; margin-left: 12px; width: 10px; height: 5px; border: solid var(--choice-success); border-width: 0 0 2.5px 2.5px; transform: translateY(-2px) rotate(-45deg); }
.own span { margin-right: 12px; }
.said { max-height: min(30vh, 240px); margin-top: 10px; padding: 0 4px; overflow-y: auto; font-size: 15px; line-height: 20px; }
.said.scrolls { -webkit-mask: linear-gradient(#000 calc(100% - 36px), transparent); mask: linear-gradient(#000 calc(100% - 36px), transparent); }
.said.scrolls::after { content: ''; display: block; height: 28px; }
.others { color: color-mix(in srgb, var(--foreground) 64%, transparent); font-size: 14px; }
#actions .comment + .others { margin-top: 8px; }
#actions .others p + p { margin-top: 4px; }
@media (prefers-reduced-motion: no-preference) {
	.action-row button { transition: transform ${STORED.slide}ms cubic-bezier(0.23, 1, 0.32, 1), opacity ${STORED.slide / 2}ms ease; }
	.sending .confirm { position: relative; z-index: 1; transform: translateX(var(--slide)); }
	.sending .action-row .confirm { opacity: 1; background: color-mix(in srgb, var(--choice-success) 55%, var(--background)); color: color-mix(in srgb, var(--choice-on-success) 70%, transparent); }
	#actions.sending .action-row button:not(.confirm) { opacity: 0; }
}
.beside #actions { position: relative; padding: 0; }
.beside .own span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beside .said { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); column-gap: 40px; margin: 0; padding: 0 16px 12px; }
.beside .said .comment { max-width: 760px; }
.beside #actions .others { grid-column: 2; max-width: 340px; margin: 0; }
.beside #actions > .action-row { position: absolute; right: 12px; bottom: calc(100% + 10px); max-width: calc(100% - var(--tabs) - 48px); }
.beside #actions .own { flex: 0 1 auto; min-width: var(--pick); }
.beside #actions > .action-row button { flex: none; padding: 8px 20px; white-space: nowrap; }
.beside #actions > .action-row button:first-child { min-width: var(--pick); }
.beside #actions > .action-row button:last-child { min-width: var(--change); }
.beside #actions form:not([hidden]) { display: flex; align-items: flex-end; gap: 8px; padding: 0 12px 12px; }
.beside #actions form .action-row { flex: 0 1 auto; }
.beside #actions form .action-row button { flex: 0 1 auto; padding: 8px 20px; }
.beside #actions textarea { flex: 1 1 50%; min-width: 0; margin: 0; }
.beside > .hint:not([hidden]) { display: flex; align-items: center; justify-content: flex-end; gap: 12px; padding: 0 12px 12px; text-align: right; }
.beside > .hint button { flex: none; margin: 0; }
.gauge { position: absolute; visibility: hidden; }
.gauge > * { flex: none; white-space: pre; }
.gauge button { padding: 8px 20px; }
@media (min-width: 500px) and (max-height: 500px) {
	.typing > :is(.title, #question, #tabs) { display: none; }
	.beside.typing #actions form { padding-top: 12px; }
	.typing form { display: flex; gap: 8px; }
	.typing form .action-row { flex: 0 1 50%; }
	.typing #actions textarea { flex: 1; min-height: 44px; margin: 0; resize: none; }
}
#view-large { position: fixed; inset: 0; width: 100%; max-width: none; max-height: none; margin: 0; border: 0; background: var(--background); color: var(--foreground); touch-action: pan-x pan-y; user-select: none; -webkit-user-select: none; }
#view-large > div { flex: 1; min-height: 0; display: flex; overflow: auto; overscroll-behavior: contain; scrollbar-width: none; cursor: grab; }
#view-large > div::-webkit-scrollbar { display: none; }
#view-large > div:focus { outline: none; }
#view-large > div > img { flex: none; margin: auto; }
#view-large footer { flex: none; position: relative; display: grid; place-items: center; height: 64px; padding: 14px 16px 10px; }
#view-large figure { position: relative; margin: 0; overflow: hidden; border-radius: 8px; }
#view-large figure img { display: block; max-width: 120px; max-height: 64px; }
#view-large i { position: absolute; box-sizing: border-box; border: 2px solid var(--choice-primary); border-radius: 5px; box-shadow: 0 0 0 200px rgb(0 0 0 / 50%); }
#view-large button { position: absolute; right: 16px; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: var(--choice-neutral); color: var(--foreground); cursor: pointer; }
.state { margin: auto; padding: 24px; color: var(--muted-foreground); text-align: center; }
`;

export const SHELL_LIB = String.raw`
var RETRY = { window: ${LATE_KEY.window}, pause: ${LATE_KEY.pause} };
var STORED = ${JSON.stringify(STORED)};
var PLACEHOLDER = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(PLACEHOLDER_SVG)});
var BRIDGE = ${JSON.stringify(PAGE_BRIDGE)};
var BRIDGE_HASH = '${PAGE_BRIDGE_HASH}';
var LINKS = ${JSON.stringify(PAGE_LINKS)};
var LINKS_HASH = '${PAGE_LINKS_HASH}';
var STORAGE = ${JSON.stringify(PAGE_STORAGE)};

${NAVIGATION_KEY}
${TAB_VIDEOS}
${ENLARGE_PICTURES}

// Fetches url and asks again every RETRY.pause ms while the answer is 404, until RETRY.window ms
// have passed since the first ask. A storage may show a new key late; the last answer counts.
async function fetchRetry(url, init, io) {
	var start = io.now();
	for (;;) {
		var response = await io.fetch(url, init);
		if (response.status !== 404 || io.now() - start + RETRY.pause > RETRY.window) return response;
		await io.sleep(RETRY.pause);
	}
}

// Asks for the view again every RETRY.pause ms until an answer carries a context, for up to
// RETRY.window ms: a view opened from a question may show before that question's context does.
// Resolves to that answer, whose context comes with the binding of a question answered in the
// view, or to null once the window passed.
async function fetchContext(url, init, io) {
	var start = io.now();
	for (;;) {
		if (io.now() - start + RETRY.pause > RETRY.window) return null;
		await io.sleep(RETRY.pause);
		try {
			var response = await io.fetch(url, init);
			if (response.ok) {
				var answer = await response.json();
				if (answer.context) return answer;
			}
		} catch (error) {}
	}
}

function tabKey(label) {
	var key = 0;
	for (var i = 0; i < label.length; i++) key = (Math.imul(key, 31) + label.charCodeAt(i)) >>> 0;
	return key.toString(36).padStart(7, '0');
}

// The option of a binding whose tab has this label, else null.
function boundOption(binding, label) {
	var options = binding && Array.isArray(binding.options) ? binding.options : [];
	for (var i = 0; i < options.length; i++) if (options[i] && options[i].tab === label) return options[i];
	return null;
}

// Random bytes as base64url without padding: 16 bytes make the 22 characters of a choice id.
function choiceId(bytes) {
	var text = '';
	for (var i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
	return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

var STATIC_POLICY = "default-src 'none'; script-src '" + BRIDGE_HASH + "' '" + LINKS_HASH + "'; style-src https: 'unsafe-inline'; img-src https: data: blob:; media-src https: data: blob:; font-src https: data:; connect-src data: blob:";

function themeCss(vars, dark) {
	var lines = Object.keys(vars).map(function (name) { return '--' + name + ': ' + vars[name] + ';'; }).join(' ');
	return ':root { ' + lines + ' color-scheme: ' + (dark ? 'dark' : 'light') + '; } body { margin: 16px; background: var(--background); color: var(--foreground); font: 16px/1.5 system-ui, -apple-system, sans-serif; }';
}

function pagePrefix(vars, dark, raw, bridge, script) {
	var wrap = function (text) { return '<script>' + text + '<\/script>'; };
	return '<!doctype html>' + (script ? '' : '<meta http-equiv="Content-Security-Policy" content="' + STATIC_POLICY + '">') +
		'<meta name="viewport" content="width=device-width, initial-scale=1">' + wrap(LINKS) + (script ? wrap(STORAGE) : '') + (bridge ? wrap(BRIDGE) : '') +
		(raw ? '' : '<style data-view-theme>' + themeCss(vars, dark) + '</style>');
}

// The letter of each tab: A, B, C by order among the options, and '' for a tab that is none.
function optionLetters(tabs) {
	var count = 0;
	return tabs.map(function (tab) { return tab.role === 'option' ? String.fromCharCode(65 + count++) : ''; });
}

// The index of the option drawn as name, such as 'A: Compact', else -1.
function optionNamed(tabs, letters, name) {
	return tabs.findIndex(function (tab, index) { return letters[index] !== '' && letters[index] + ': ' + tab.label === name; });
}

// A CSS value that cannot end a declaration, a rule or the style block, else null.
function safeCss(value) {
	var text = String(value).trim();
	return text !== '' && !/[;{}<>\\]|\/\*/.test(text) ? text : null;
}

// The theme blocks that apply in this colour scheme: theme, then light or dark, the later winning.
function themeBlocks(theme, dark) {
	var vars = {};
	[theme && theme.theme, theme && (dark ? theme.dark : theme.light)].forEach(function (block) {
		if (!block || typeof block !== 'object') return;
		Object.keys(block).forEach(function (name) {
			var value = safeCss(block[name]);
			if (/^[a-z0-9-]{1,64}$/.test(name) && value !== null) vars[name] = value;
		});
	});
	return vars;
}

// The value of each variable by read(name), without the empty and the unsafe ones.
function resolveVars(names, read) {
	var vars = {};
	names.forEach(function (name) {
		var value = safeCss(read(name));
		if (value !== null) vars[name] = value;
	});
	return vars;
}

var MEDIA = /(["'=(])media:(\d{1,3})(?!\d)/g;
function mediaIndexes(text) {
	var found = [];
	String(text).replace(MEDIA, function (whole, before, index) {
		if (found.indexOf(Number(index)) < 0) found.push(Number(index));
		return whole;
	});
	return found;
}

// The address a page shows for a media index: its URL, or a placeholder of its own when it did not load.
function pageSource(url, index) {
	return url || PLACEHOLDER + '#' + index;
}
function resolveMedia(text, urls) {
	return String(text).replace(MEDIA, function (whole, before, index) {
		var url = urls[Number(index)];
		return url === undefined ? whole : before + pageSource(url, Number(index));
	});
}

// The elements the shell draws typed content with. Any other tag draws nothing.
var TAGS = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br', 'div', 'span', 'a', 'img', 'u', 'mark', 'sub', 'sup', 'details', 'summary'];

// The media indexes of a Markdown tab's map from image destination to index, each once.
function mapIndexes(map) {
	var found = [];
	Object.keys(map || {}).forEach(function (key) {
		var index = map[key];
		if (typeof index === 'number' && found.indexOf(index) < 0) found.push(index);
	});
	return found;
}

function imageIndex(src, map) {
	var index = Object.prototype.hasOwnProperty.call(map, src) ? map[src] : undefined;
	return typeof index === 'number' ? index : undefined;
}

// The URL of a Markdown image, '' for one whose probe failed, and undefined for one the shell may not load.
function imageSource(src, images) {
	if (!images) return undefined;
	var key = String(src || '');
	var url = images.urls[imageIndex(key, images.map)];
	if (url !== undefined) return url;
	var remote = /^(?:https?:)?\/\/(.+)$/i.exec(key);
	return remote ? 'https://' + remote[1] : undefined;
}

// A link the shell may open: an http or https URL, or t.me without a scheme. Null for any other.
function safeLink(href) {
	var text = String(href).trim();
	if (/^t\.me\//i.test(text)) text = 'https://' + text;
	var url;
	try {
		url = new URL(text);
	} catch (error) {
		return null;
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
	return { href: url.href, telegram: url.hostname === 't.me' };
}

function pageLink(href) {
	return safeLink(href) || (/^(mailto|tel):./i.test(href) ? { href: href, contact: true } : null);
}

function linkNode(link, children) {
	return { t: 'a', href: link.href, telegram: link.telegram, contact: link.contact, c: children };
}

function addressText(href) {
	return href.length > 200 ? href.slice(0, 200) + '\u2026' : href;
}

// The HTML tags Telegram draws, each with the element the shell draws for it.
var HTML = {
	b: 'strong', strong: 'strong', i: 'em', em: 'em', cite: 'em', u: 'u', ins: 'u', s: 'del', strike: 'del', del: 'del', code: 'code', mark: 'mark', sub: 'sub', sup: 'sup', a: 'a', br: 'br', 'tg-spoiler': 'span', 'tg-time': 'span',
	p: 'p', footer: 'p', h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h4', h5: 'h5', h6: 'h6', pre: 'pre', hr: 'hr', ul: 'ul', ol: 'ol', li: 'li', blockquote: 'blockquote', aside: 'blockquote', details: 'details', summary: 'summary', table: 'table', tr: 'tr', th: 'th', td: 'td',
};
var HTML_BLOCK = /^ {0,3}<(p|footer|h[1-6]|pre|hr|ul|ol|blockquote|aside|details|table)(?=[\s>\/])/i;
var ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: '\u00a0', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d' };
function tagsIn() { return /<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi; }

function decoded(text) {
	return text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]{2,6}));/gi, function (whole, hex, decimal, name) {
		if (name) return Object.prototype.hasOwnProperty.call(ENTITIES, name) ? ENTITIES[name] : whole;
		var code = hex ? parseInt(hex, 16) : Number(decimal);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});
}

// The node of an HTML tag with its children. A link the shell may not open is a span.
function htmlNode(name, attributes, children) {
	if (name === 'a') {
		var href = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/i.exec(attributes);
		var link = href && pageLink(decoded(href[1] || href[2] || href[3] || ''));
		return link ? linkNode(link, children) : { t: 'span', c: children };
	}
	var node = { t: HTML[name], c: name === 'details' ? paragraphs(children) : children };
	var align = (name === 'th' || name === 'td') && /(?:^|\s)align\s*=\s*["']?(left|center|right)\b/i.exec(attributes);
	if (align) node.k = align[1].toLowerCase();
	if (name === 'details' && /(?:^|\s)open(?=$|[\s=])/i.test(attributes)) node.open = true;
	return name === 'table' ? { t: 'div', k: 'wide', c: [node] } : node;
}

// HTML as nodes. A tag Telegram does not draw leaves its content.
function htmlNodes(html) {
	var stack = [{ c: [] }];
	var tags = tagsIn();
	var at = 0;
	var found;
	function put(node) { stack[stack.length - 1].c.push(node); }
	function write(text) {
		var plain = stack.some(function (open) { return open.name === 'a' || open.name === 'code' || open.name === 'pre'; });
		(plain ? [text] : linked(text)).forEach(put);
	}
	function close(depth) {
		while (stack.length > depth) {
			var done = stack.pop();
			put(htmlNode(done.name, done.attributes, done.c));
		}
	}
	while ((found = tags.exec(html))) {
		if (found.index > at) write(decoded(html.slice(at, found.index)));
		at = tags.lastIndex;
		var name = found[2].toLowerCase();
		if (!Object.prototype.hasOwnProperty.call(HTML, name)) continue;
		if (name === 'br' || name === 'hr') { put({ t: name }); continue; }
		if (!found[1]) { stack.push({ name: name, attributes: found[3], c: [] }); continue; }
		for (var depth = stack.length - 1; depth > 0; depth--) if (stack[depth].name === name) { close(depth); break; }
	}
	if (at < html.length) write(decoded(html.slice(at)));
	close(1);
	return stack[0].c;
}

var INLINE = ['strong', 'em', 'u', 'del', 'code', 'mark', 'sub', 'sup', 'a', 'br', 'span', 'img'];

// Nodes with each run of text and inline elements between two blocks as a paragraph.
function paragraphs(nodes) {
	var out = [];
	var run = [];
	function end() {
		if (run.some(function (node) { return typeof node !== 'string' || !blank(node); })) out.push({ t: 'p', c: run });
		run = [];
	}
	nodes.forEach(function (node) {
		if (typeof node === 'string' || INLINE.indexOf(node.t) > -1) run.push(node);
		else { end(); out.push(node); }
	});
	end();
	return out;
}

// The HTML element that opens at text[i] as { name, attributes, inner, start, end }, or null for a tag Telegram does not draw or one that never closes.
function elementAt(text, i) {
	var tags = tagsIn();
	tags.lastIndex = i;
	var first = tags.exec(text);
	if (!first || first.index !== i || first[1]) return null;
	var name = first[2].toLowerCase();
	if (!Object.prototype.hasOwnProperty.call(HTML, name)) return null;
	var start = tags.lastIndex;
	if (name === 'br' || name === 'hr') return { name: name, attributes: '', inner: '', start: start, end: start };
	var found;
	for (var depth = 1; (found = tags.exec(text));) {
		if (found[2].toLowerCase() !== name) continue;
		depth += found[1] ? -1 : 1;
		if (depth === 0) return { name: name, attributes: first[3], inner: text.slice(start, found.index), start: start, end: tags.lastIndex };
	}
	return null;
}

// [label](target) at text[i], with nested brackets and parentheses, or null.
function linkAt(text, i) {
	var depth = 0;
	var j = i;
	for (; j < text.length; j++) {
		var c = text.charAt(j);
		if (c === '\\') { j++; continue; }
		if (c === '[') depth++;
		else if (c === ']' && --depth === 0) break;
	}
	if (j >= text.length || text.charAt(j + 1) !== '(') return null;
	var parens = 1;
	var k = j + 2;
	for (; k < text.length; k++) {
		var d = text.charAt(k);
		if (d === '\\') { k++; continue; }
		if (d === '\n') return null;
		if (d === '(') parens++;
		else if (d === ')' && --parens === 0) break;
	}
	if (k >= text.length) return null;
	var target = text.slice(j + 2, k).trim().replace(/^<(.*)>$/, '$1').split(/\s+/)[0] || '';
	return { label: text.slice(i + 1, j), href: target, end: k + 1 };
}

// *em*, _em_, **strong**, __strong__, ~~del~~, ==mark== or ||spoiler|| at text[i], or null.
function emphasisAt(text, i) {
	var mark = text.charAt(i);
	var double = text.charAt(i + 1) === mark;
	if ('~=|'.indexOf(mark) > -1 && !double) return null;
	var delimiter = double ? mark + mark : mark;
	var open = i + delimiter.length;
	if (open >= text.length || /\s/.test(text.charAt(open))) return null;
	if (mark === '_' && i > 0 && /[A-Za-z0-9]/.test(text.charAt(i - 1))) return null;
	var close = open;
	for (;;) {
		close = text.indexOf(delimiter, close + 1);
		if (close === -1) return null;
		if (/\s/.test(text.charAt(close - 1))) continue;
		if (mark === '_' && /[A-Za-z0-9]/.test(text.charAt(close + delimiter.length))) continue;
		if (!double && text.charAt(close + 1) === mark) { close++; continue; }
		break;
	}
	return { tag: { '~': 'del', '=': 'mark', '|': 'span' }[mark] || (double ? 'strong' : 'em'), inner: text.slice(open, close), end: close + delimiter.length };
}

// An address, an e-mail or a mention that Telegram links by itself.
var BARE = /^(?:((?:https?:\/\/|t\.me\/)[^\s<>]*[^\s<>.,:;!?'")\]*_~|])|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)|@([A-Za-z]\w{2,31})(?!\w))/i;
function bareAt(text, i) {
	var found = (i === 0 || !/[\w@\/.]/.test(text.charAt(i - 1))) && BARE.exec(text.slice(i, i + 2048));
	var link = found && pageLink(found[1] ? found[1] : found[2] ? 'mailto:' + found[2] : 'https://t.me/' + found[3]);
	return link ? { node: linkNode(link, [found[0]]), end: i + found[0].length } : null;
}

// Text with its addresses, e-mails and mentions as links.
function linked(text) {
	var out = [];
	var at = 0;
	for (var i = 0, found; i < text.length; i++) {
		if (!(found = bareAt(text, i))) continue;
		if (i > at) out.push(text.slice(at, i));
		out.push(found.node);
		at = found.end;
		i = at - 1;
	}
	return at < text.length ? out.concat(text.slice(at)) : out;
}

// Inline Markdown as nodes: a string is a text node, { t, c } an element. A tag Telegram does not draw stays text.
function markdownInline(text, inLink) {
	var out = [];
	var buffer = '';
	var i = 0;
	function push(node) {
		if (buffer) { out.push(buffer); buffer = ''; }
		out.push(node);
	}
	while (i < text.length) {
		var ch = text.charAt(i);
		var rest = text.slice(i);
		var found;
		if (ch === '\\' && i + 1 < text.length) {
			var next = text.charAt(i + 1);
			if (next === '\n') { push({ t: 'br' }); i += 2; continue; }
			if (/[!-\/:-@\[-\x60{-~]/.test(next)) { buffer += next; i += 2; continue; }
		}
		if (ch === '\n') {
			if (/ {2,}$/.test(buffer)) { buffer = buffer.replace(/ +$/, ''); push({ t: 'br' }); }
			else buffer += '\n';
			i++;
			continue;
		}
		if (ch === '\x60') {
			var run = /^\x60+/.exec(rest)[0];
			var end = text.indexOf(run, i + run.length);
			if (end > -1) {
				push({ t: 'code', c: [text.slice(i + run.length, end).replace(/^ (.+) $/, '$1')] });
				i = end + run.length;
				continue;
			}
			buffer += run;
			i += run.length;
			continue;
		}
		if (ch === '<' && (found = /^<((?:https?:\/\/|t\.me\/|mailto:|tel:)[^\s<>]+)>/i.exec(rest))) {
			var auto = pageLink(found[1]);
			if (auto) { push(linkNode(auto, [found[1]])); i += found[0].length; continue; }
		}
		if (ch === '<' && (found = elementAt(text, i))) {
			push(found.name === 'br' || found.name === 'hr' ? { t: found.name } : htmlNode(found.name, found.attributes, markdownInline(found.inner, inLink || found.name === 'a')));
			i = found.end;
			continue;
		}
		if (ch === '&' && (found = /^&#?\w{1,8};/.exec(rest))) {
			buffer += decoded(found[0]);
			i += found[0].length;
			continue;
		}
		if (ch === '!' && text.charAt(i + 1) === '[' && (found = linkAt(text, i + 1))) {
			push({ t: 'img', src: found.href, alt: found.label });
			i = found.end;
			continue;
		}
		if (ch === '[' && (found = /^\[\^([^\]\s]+)\]/.exec(rest))) {
			push({ t: 'sup', c: [found[1]] });
			i += found[0].length;
			continue;
		}
		if (ch === '$' && (found = /^\$(?!\s)([^$\n]*[^\s$\\])\$(?!\d)/.exec(rest))) {
			push({ t: 'code', c: [found[1]] });
			i += found[0].length;
			continue;
		}
		if (!inLink && (found = bareAt(text, i))) { push(found.node); i = found.end; continue; }
		if (ch === '<' && (found = /^<\/([a-z][a-z0-9-]*)\s*>/i.exec(rest)) && Object.prototype.hasOwnProperty.call(HTML, found[1].toLowerCase())) { i += found[0].length; continue; }
		if (ch === '[' && (found = linkAt(text, i))) {
			var link = pageLink(found.href);
			var label = markdownInline(found.label, true);
			push(link ? linkNode(link, label) : { t: 'span', c: label });
			i = found.end;
			continue;
		}
		if ('*_~=|'.indexOf(ch) > -1 && (found = emphasisAt(text, i))) {
			push({ t: found.tag, c: markdownInline(found.inner, inLink) });
			i = found.end;
			continue;
		}
		buffer += ch;
		i++;
	}
	if (buffer) out.push(buffer);
	return out;
}

var ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])\s+(.*)$/;
var RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
var FENCE = /^ {0,3}(\x60{3,}|~{3,})/;
var HEADING = /^ {0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/;
var UNDERLINE = /^ {0,3}([=-])\1*\s*$/;
var QUOTE = /^ {0,3}>/;
var SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

// A table cell, with its side as a class. Telegram centres a header without one.
function cellNode(tag, children, side) { return side ? { t: tag, k: String(side), c: children } : { t: tag, c: children }; }

function blank(line) { return /^\s*$/.test(line); }
function tableAt(lines, i) { return i + 1 < lines.length && lines[i].indexOf('|') > -1 && lines[i + 1].indexOf('|') > -1 && SEPARATOR.test(lines[i + 1]); }
function startsBlock(lines, i) { var line = lines[i]; return FENCE.test(line) || HEADING.test(line) || QUOTE.test(line) || RULE.test(line) || ITEM.test(line) || HTML_BLOCK.test(line) || tableAt(lines, i); }
// The cells of a table row; an escaped pipe stays in its cell.
function cells(line) {
	var text = line.trim().replace(/^\|/, '').replace(/\|$/, '');
	var out = [''];
	for (var i = 0; i < text.length; i++) {
		if (text.charAt(i) === '\\' && text.charAt(i + 1) === '|') { out[out.length - 1] += '|'; i++; }
		else if (text.charAt(i) === '|') out.push('');
		else out[out.length - 1] += text.charAt(i);
	}
	return out.map(function (cell) { return cell.trim(); });
}

// Block Markdown as nodes: headings, fenced code, quotes, lists, tables, rules, HTML blocks and paragraphs.
// As in Telegram, an HTML block is HTML alone up to the next blank line, and Markdown again after it.
function markdownBlocks(text) {
	var lines = String(text).replace(/\r\n?/g, '\n').split('\n').map(function (line) {
		return line.replace(/^\t+/, function (tabs) { return '    '.repeat(tabs.length); });
	});
	var out = [];
	var i = 0;
	var found;
	while (i < lines.length) {
		var line = lines[i];
		if (blank(line)) { i++; continue; }
		if ((found = FENCE.exec(line))) {
			var close = new RegExp('^ {0,3}' + (found[1].charAt(0) === '~' ? '~' : '\\x60') + '{' + found[1].length + ',}\\s*$');
			var code = [];
			i++;
			while (i < lines.length && !close.test(lines[i])) code.push(lines[i++]);
			i++;
			out.push({ t: 'pre', c: [{ t: 'code', c: [code.join('\n')] }] });
			continue;
		}
		if ((found = HEADING.exec(line))) {
			out.push({ t: 'h' + found[1].length, c: markdownInline(found[2]) });
			i++;
			continue;
		}
		if (RULE.test(line)) { out.push({ t: 'hr' }); i++; continue; }
		if (HTML_BLOCK.test(line)) {
			var source = lines.slice(i).join('\n').replace(/^ +/, '');
			if ((found = elementAt(source, 0))) {
				var gap = source.search(/\n[ \t]*(\n|$)/);
				if (gap < 0) gap = source.length;
				if (found.end > gap) out.push(htmlNode(found.name, found.attributes, paragraphs(htmlNodes(source.slice(found.start, gap))).concat(markdownBlocks(source.slice(gap, found.start + found.inner.length)))));
				else out = out.concat(paragraphs(htmlNodes(source.slice(0, gap))));
				lines = source.slice(Math.max(found.end, gap)).split('\n');
				i = 0;
				continue;
			}
		}
		if (QUOTE.test(line)) {
			var quoted = [];
			while (i < lines.length && (QUOTE.test(lines[i]) || (!blank(lines[i]) && !blank(quoted[quoted.length - 1]) && !startsBlock(lines, i)))) quoted.push(lines[i++].replace(/^ {0,3}> ?/, ''));
			out.push({ t: 'blockquote', c: markdownBlocks(quoted.join('\n')) });
			continue;
		}
		if ((found = ITEM.exec(line))) {
			var ordered = found[3] !== undefined;
			var list = { t: ordered ? 'ol' : 'ul', c: [] };
			if (ordered && Number(found[3]) !== 1) list.start = Number(found[3]);
			while (i < lines.length && (found = ITEM.exec(lines[i])) && (found[3] !== undefined) === ordered) {
				var indent = found[1].length + found[2].length + 1;
				var body = [found[4]];
				i++;
				while (i < lines.length) {
					if (blank(lines[i])) {
						var j = i;
						while (j < lines.length && blank(lines[j])) j++;
						if (j < lines.length && /^ {2,}\S/.test(lines[j])) { while (i < j) { body.push(''); i++; } continue; }
						if (j < lines.length && (found = ITEM.exec(lines[j])) && (found[3] !== undefined) === ordered) i = j;
						break;
					}
					if (/^ {2,}\S/.test(lines[i])) { body.push(lines[i++].replace(new RegExp('^ {0,' + indent + '}'), '')); continue; }
					if (startsBlock(lines, i)) break;
					body.push(lines[i++]);
				}
				var box = /^\[([ xX])\]\s+/.exec(body[0]);
				if (box) body[0] = (box[1] === ' ' ? '\u2610 ' : '\u2611 ') + body[0].slice(box[0].length);
				var inner = markdownBlocks(body.join('\n'));
				list.c.push(Object.assign({ t: 'li', c: inner.length === 1 && inner[0].t === 'p' ? inner[0].c : inner }, box ? { k: 'task' } : {}));
				if (i < lines.length && blank(lines[i])) break;
			}
			out.push(list);
			continue;
		}
		if ((found = /^ {0,3}\$\$\s*(.*?)\s*\$\$\s*$/.exec(line))) { out.push({ t: 'pre', c: [{ t: 'code', c: [found[1]] }] }); i++; continue; }
		if ((found = /^ {0,3}\[\^([^\]\s]+)\]:\s*(.*)$/.exec(line))) { out.push({ t: 'p', c: [{ t: 'sup', c: [found[1]] }, ' '].concat(markdownInline(found[2])) }); i++; continue; }
		if (tableAt(lines, i)) {
			var head = cells(line);
			var sides = cells(lines[i + 1]).map(function (mark) { return /:$/.test(mark) ? (/^:/.test(mark) ? 'center' : 'right') : /^:/.test(mark) ? 'left' : undefined; });
			var rows = [];
			i += 2;
			while (i < lines.length && !blank(lines[i]) && lines[i].indexOf('|') > -1) rows.push(cells(lines[i++]));
			var cell = function (tag) { return function (text, at) { return cellNode(tag, markdownInline(text), sides[at]); }; };
			out.push({ t: 'div', k: 'wide', c: [{ t: 'table', c: [
				{ t: 'thead', c: [{ t: 'tr', c: head.map(cell('th')) }] },
				{ t: 'tbody', c: rows.map(function (row) { return { t: 'tr', c: row.map(cell('td')) }; }) },
			] }] });
			continue;
		}
		var paragraph = [line];
		i++;
		while (i < lines.length && !blank(lines[i]) && !UNDERLINE.test(lines[i]) && (!startsBlock(lines, i) || /^ {0,3}(?!1[.)])\d+[.)]\s/.test(lines[i]))) paragraph.push(lines[i++]);
		if (i < lines.length && (found = UNDERLINE.exec(lines[i]))) { out.push({ t: found[1] === '=' ? 'h1' : 'h2', c: markdownInline(paragraph.join('\n')) }); i++; continue; }
		out.push({ t: 'p', c: markdownInline(paragraph.join('\n')) });
	}
	return out;
}

// A unified diff as one line node each, classed as meta, hunk, add, del or ctx.
function diffLines(text) {
	return String(text).replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(function (line) {
		var kind = /^(diff |index |\+\+\+ |--- |new file|deleted file|similarity |rename )/.test(line) ? 'meta' : /^@@/.test(line) ? 'hunk' : line.charAt(0) === '+' ? 'add' : line.charAt(0) === '-' ? 'del' : 'ctx';
		return { t: 'div', k: kind, c: [line === '' ? ' ' : line] };
	});
}

// The items of a gallery tab, in order, as { kind, index, src, caption }. urls holds the probed URL
// of each media index, '' for one that did not load.
function galleryItems(gallery, urls) {
	return (Array.isArray(gallery) ? gallery : []).filter(function (item) {
		return item && typeof item.media === 'number';
	}).map(function (item) {
		return { kind: /^video\//.test(String(item.type)) ? 'video' : 'image', index: item.media, src: urls[item.media] || '', caption: typeof item.caption === 'string' ? item.caption : '' };
	});
}

var RICH = { bold: 'strong', italic: 'em', underline: 'u', strikethrough: 'del', code: 'code', marked: 'mark', subscript: 'sub', superscript: 'sup' };

// A rich text value as nodes: a string, a list, or an object with text.
function richNodes(value) {
	if (typeof value === 'string') return value.split('\n').flatMap(function (line, i) { return (i > 0 ? [{ t: 'br' }] : []).concat(line === '' ? [] : [line]); });
	if (Array.isArray(value)) return value.flatMap(richNodes);
	if (!value || typeof value !== 'object') return [];
	if (value.type === 'mathematical_expression') return [{ t: 'code', c: [String(value.expression)] }];
	var children = richNodes(value.text);
	if (Object.prototype.hasOwnProperty.call(RICH, value.type)) return [{ t: RICH[value.type], c: children }];
	var href = { url: value.url, email_address: 'mailto:' + value.email_address, phone_number: 'tel:' + value.phone_number, mention: 'https://t.me/' + value.username }[value.type];
	var link = href && pageLink(String(href));
	return link ? [linkNode(link, children)] : children;
}

function plainWords(value) {
	if (Array.isArray(value)) return value.map(plainWords).join('');
	return typeof value === 'string' ? value : value && typeof value === 'object' ? plainWords(value.text) : '';
}

function listNode(items) {
	var numbered = items.some(function (item) { return item.value !== undefined || item.type !== undefined || /^\d/.test(String(item.label || '')); });
	var list = { t: numbered ? 'ol' : 'ul', c: items.map(function (item) {
		var inner = blocksNodes(item.blocks);
		var content = inner.length === 1 && inner[0].t === 'p' ? inner[0].c : inner;
		if (!item.has_checkbox) return { t: 'li', c: content };
		var box = item.is_checked ? '\u2611 ' : '\u2610 ';
		return { t: 'li', k: 'task', c: typeof content[0] === 'string' ? [box + content[0]].concat(content.slice(1)) : [box].concat(content) };
	}) };
	if (numbered && items[0].value > 1) list.start = items[0].value;
	return list;
}

function blockNode(block) {
	var text = richNodes(block.text);
	if (block.type === 'heading') return { t: 'h' + Math.min(6, Math.max(1, Number(block.size) || 1)), c: text };
	if (block.type === 'pre') return { t: 'pre', c: [{ t: 'code', c: [plainWords(block.text)] }] };
	if (block.type === 'divider') return { t: 'hr' };
	if (block.type === 'mathematical_expression') return { t: 'pre', c: [{ t: 'code', c: [String(block.expression)] }] };
	if (block.type === 'blockquote' || block.type === 'expandable_blockquote') return { t: 'blockquote', c: (Array.isArray(block.blocks) ? blocksNodes(block.blocks) : text).concat(creditOf(block)) };
	if (block.type === 'pullquote') return { t: 'blockquote', c: text.concat(creditOf(block)) };
	if (block.type === 'details') return Object.assign({ t: 'details', c: [{ t: 'summary', c: richNodes(block.summary) }].concat(blocksNodes(block.blocks)) }, block.is_open ? { open: true } : {});
	if (Array.isArray(block.items) && block.items.length > 0) return listNode(block.items.filter(function (item) { return item && typeof item === 'object'; }));
	if (Array.isArray(block.cells)) return { t: 'div', k: 'wide', c: [{ t: 'table', c: block.cells.map(function (row) {
		return { t: 'tr', c: (Array.isArray(row) ? row : []).map(function (cell) { return cellNode(cell && cell.is_header ? 'th' : 'td', richNodes(cell && cell.text), cell && cell.align); }) };
	}) }] };
	if (Array.isArray(block.blocks)) return { t: 'div', c: blocksNodes(block.blocks) };
	return text.length > 0 ? { t: 'p', c: text } : null;
}

function creditOf(block) {
	return block.credit ? [{ t: 'em', c: richNodes(block.credit) }] : [];
}

// Telegram's blocks as nodes. A block without words, such as a photo or a map, draws nothing.
function blocksNodes(blocks) {
	return (Array.isArray(blocks) ? blocks : []).filter(function (block) { return block && typeof block === 'object'; }).map(blockNode).filter(function (node) { return node !== null; });
}

// The question of an old desk button as nodes: its text in paragraphs at each blank line, and each
// link range start,end,href of an http or https URL as a link. A range that is malformed, overlaps
// or names another scheme stays text.
function legacyNodes(question, links) {
	var blocks = [{ t: 'p', k: 'plain', c: [] }];
	var text = function (value) {
		value.split(/\n[ \t]*\n\s*/).forEach(function (part, i) {
			if (i > 0) blocks.push({ t: 'p', k: 'plain', c: [] });
			if (part) blocks[blocks.length - 1].c.push(part);
		});
	};
	var at = 0;
	links.forEach(function (value) {
		var found = /^([0-9]+),([0-9]+),(.+)$/.exec(value);
		if (!found) return;
		var start = Number(found[1]);
		var end = Number(found[2]);
		var url;
		try {
			url = new URL(found[3]);
		} catch (error) {
			return;
		}
		if ((url.protocol !== 'https:' && url.protocol !== 'http:') || start < at || end <= start || end > question.length) return;
		text(question.slice(at, start));
		blocks[blocks.length - 1].c.push({ t: 'a', href: url.href, telegram: url.hostname === 't.me' || url.hostname === 'telegram.me', c: [question.slice(start, end)] });
		at = end;
	});
	text(question.slice(at));
	return blocks;
}

// The tab an old desk button names in c: its full label, or the tag before ': ' in it. -1 for none.
function legacyTab(tabs, chosen) {
	if (!chosen) return -1;
	return tabs.findIndex(function (tab) {
		var split = tab.label.indexOf(': ');
		return tab.label === chosen || (split > 0 && tab.label.slice(0, split) === chosen);
	});
}

// A question's body as nodes.
function contextNodes(body) {
	if (!body || typeof body !== 'object') return [];
	if (typeof body.markdown === 'string') return markdownBlocks(body.markdown);
	if (typeof body.html === 'string') return paragraphs(htmlNodes(body.html));
	return blocksNodes(body.blocks);
}
`;

const SHELL_MAIN = String.raw`
var app = window.Telegram && window.Telegram.WebApp;
var root = document.documentElement;
var view = document.getElementById('view');
var SANDBOX = '${PAGE_SANDBOX}';
var AWAY = ${AWAY};
var CHECK = ${CHECK};
var REQUEST = { shown: ${REQUEST.shown}, deadline: ${REQUEST.deadline} };
var MEDIA_LIFE = ${MEDIA_URL_LIFE};
var VARS = ${JSON.stringify(THEME_VARIABLES)};
var CLASSES = ['wide', 'diff', 'add', 'del', 'hunk', 'meta', 'ctx', 'markdown', 'context', 'muted', 'plain', 'task', 'left', 'center', 'right'];

function data(id) {
	try {
		return JSON.parse(document.getElementById(id).textContent) || {};
	} catch (error) {
		return {};
	}
}
var labels = data('labels');
var theme = data('theme');
var query = new URLSearchParams(location.search);
var viewId = query.get('v');
var ref = query.get('q');
var wanted = query.get('t');
// An old desk button carries the question text in q, its links in l and the chosen tab in c. Its
// question shows from the URL, and the host is asked for none.
var annotated = query.has('r');
var legacy = query.has('l') || (query.has('c') && !annotated) || (ref !== null && !/^[A-Za-z0-9_-]{1,32}$/.test(ref));
var legacyText = legacy ? ref || '' : '';
var recommended = query.get('r');
var chosen = query.get('c');
if (legacy) ref = null;
var initData = app ? app.initData : '';
var start = /^([\w-]{22})(?:([\w-]{7})([\w-]{1,32}))?$/.exec(new URLSearchParams(initData).get('start_param') || '');
if (start && !viewId) {
	viewId = start[1];
	ref = start[3] || null;
}
// The SDK has read the launch data from the fragment, and keeps it in sessionStorage. Without the
// SDK the fragment stays for the next load.
if (app) history.replaceState(null, '', location.pathname + location.search);

var expiresAt = Infinity;
var expired = false;
var timer = 0;
var themed = [];
var frames = [];
// The pixels the page scrolled last is scrolled by; every other page follows it.
var scrolled = 0;
// Until then no picture of a page opens: the click of a tap that changed the tab may reach the new page.
var quiet = 0;
var media = [];
var mediaUntil = 0;
var probes = {};
// What each Try again button of a failed load runs, by the place it stands at.
var failures = new Map();
// The generation the host served, its mark of the question shown, the tabs, their letters and the open one, the binding of the question once visible, and the state of a choice:
// sending while the host has not answered, refused with the reason once the question takes no more,
// unsent while the last tap has no answer, and the option, comment and choice id of that tap, which
// the same choice sends again. picks are the choices the host named, and vote is the viewer's own:
// its row stands on its tab in place of Choose. Once final, as the host stored it here or the
// question is closed, the row stands on every tab in place of all buttons.
var generation = '';
var asked = '';
var tabs = [];
var letters = [];
var current = 0;
var binding = null;
var sending = false;
var refused = '';
var unsent = false;
var pending = null;
var picks = [];
var vote = null;
var final = false;
// The comment field of each option that got one, by option index, and whether its form is open.
var drafts = {};
var hint = null;
var notice = null;
var notices = {};
var actions = null;
var seen = { width: 0, height: 0 };
var still = window.matchMedia('(prefers-reduced-motion: reduce)');

function element(tag, className, text) {
	var node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}
function retryButton(run) {
	var button = element('button', '', labels.viewRetry);
	button.type = 'button';
	button.addEventListener('click', function (event) {
		event.preventDefault();
		event.stopPropagation();
		run();
	});
	return button;
}
// The button of a failed load, which coming back to the view presses too.
function reloadButton(place, load) {
	var run = function () {
		failures.delete(place);
		load();
	};
	failures.set(place, run);
	return retryButton(run);
}
function state(text, button) {
	var line = element('div', 'state', text);
	if (button) line.append(button);
	view.replaceChildren(line);
}
// Shows Loading in place once REQUEST.shown ms have passed, until the function it returns runs.
function loading(place) {
	var line = element('p', 'state', labels.viewLoading);
	var wait = setTimeout(function () { place.append(line); }, REQUEST.shown);
	return function () {
		clearTimeout(wait);
		line.remove();
	};
}
// The line at the answer buttons: a hint, a late question, or what became of a choice. Empty hides it.
function say(text, button) {
	if (!hint) return;
	hint.textContent = text;
	if (button) hint.append(button);
	hint.hidden = !text;
}
// Takes over the question of an answer: its binding, its mark, who chose, and the viewer's own
// choice.
function takeQuestion(answer) {
	binding = answer.choice || null;
	asked = answer.asked;
	picks = answer.picks || [];
	vote = (binding && picks.find(function (pick) { return pick.own && votedOption(pick); })) || null;
	final = !!vote && !!binding.closed;
}
function votedOption(pick) {
	return binding.options.find(function (option) { return option.label === pick.label; });
}
// The comment that the viewer's choice of this option has by now.
function votedComment(option) {
	return (vote && vote.label === option.label && vote.comment) || '';
}
function showQuestion() {
	say(binding && binding.closed && !vote ? labels.closed : '');
	if (vote) markChosen(tabOf(votedOption(vote)));
	var lines = pickLines(vote ? othersPicks() : picks);
	if (final || lines.length === 0) return;
	var section = element('section');
	section.id = 'picks';
	section.append.apply(section, lines);
	hint.before(section);
}
function othersPicks() {
	return picks.filter(function (pick) { return !pick.own; });
}
function choiceName(pick) {
	return pick.comment ? named(labels.chooseChanged, pick.label) : pick.label;
}
// One line for each choice with a name. One without shows only as the viewer's own.
function pickLines(list) {
	return list.filter(function (pick) { return pick.by !== undefined; }).map(function (pick) {
		var line = element('p');
		line.append(element('b', '', pick.by), ': ' + choiceName(pick) + (pick.comment ? ', \u201c' + pick.comment + '\u201d' : ''));
		return line;
	});
}
function tabOf(option) {
	return tabs.findIndex(function (tab) { return tab.label === option.tab; });
}
function tabButtons() {
	return Array.from(document.querySelectorAll('#tabs [role="tab"]'));
}
// Puts the check of the choice on this tab alone. The check makes the tab wider, so the open tab
// comes back into sight.
function markChosen(index) {
	tabButtons().forEach(function (button, position) {
		button.toggleAttribute('data-chosen', position === index);
		var status = [];
		if (button.hasAttribute('data-recommended')) status.push(labels.viewRecommended);
		if (position === index) status.push(labels.viewSelected);
		if (status.length) button.setAttribute('aria-description', status.join(', '));
		else button.removeAttribute('aria-description');
		if (position === current) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	});
}
function openOption() {
	return binding && tabs[current] ? boundOption(binding, tabs[current].label) : null;
}
function nameOf(option) {
	return letters[tabOf(option)] || option.label;
}
function bottom() {
	if (expired) return;
	var option = openOption();
	if (binding && !actions) {
		actions = choiceActions();
		view.append(actions.node);
		arrange();
	}
	if (actions) actions.update(option, !binding.closed && !refused);
	if (refused) say(refused);
	if (!unsent) return;
	if (option && option.index === pending.index) say(labels.viewUnsent, retryButton(function () { choose(option, pending.comment); }));
	else say('');
}
// The answer buttons stand at the end of the tab row where the window is at least as wide as high and
// the row holds them beside every tab, else below the page. A keyboard only lowers the window, so the
// greatest height seen at a width counts. A phone that turns can report its old height at the new
// width for a moment, so a window wider than the short side of the screen is wide at once. The buttons and the line move in the document too, so Tab
// reaches them in the order they show, and a field that moves keeps its text, focus and caret.
function arrange() {
	if (window.innerWidth !== seen.width) seen = { width: window.innerWidth, height: 0 };
	seen.height = Math.max(seen.height, window.innerHeight);
	if (expired || !actions) return;
	var wide = seen.width > Math.min(screen.width, screen.height) || seen.height <= seen.width;
	var beside = wide && actions.room <= document.getElementById('stage').clientWidth;
	if (beside !== view.classList.contains('beside')) {
		var held = document.activeElement;
		view.classList.toggle('beside', beside);
		if (beside) document.getElementById('tabs').after(actions.node, hint);
		else view.append(hint, actions.node);
		if (held !== document.activeElement) held.focus({ preventScroll: true });
	}
	actions.fit();
}
function forget() {
	if (unsent) say('');
	unsent = false;
}
function placed(label, slot, value) {
	return label.indexOf(slot) > -1 ? label.split(slot).join(value) : label + ' ' + value;
}
function named(label, name) {
	return placed(label, '{option}', name);
}
// Posts the choice of option with the launch data. A 2xx means the host stored it: the button turns
// into the row of the choice, and the view closes while it does. Old launch data, a closed question
// and a view that is gone or was replaced end the choice and keep its comment in sight; any other
// failure keeps the view open for another tap, which sends the same choice id.
function choose(option, comment) {
	if (sending) return;
	if (!pending || pending.index !== option.index || pending.comment !== comment) pending = { index: option.index, comment: comment, id: choiceId(crypto.getRandomValues(new Uint8Array(16))) };
	sending = true;
	forget();
	bottom();
	var url = '/api/answer?v=' + encodeURIComponent(viewId) + '&q=' + encodeURIComponent(ref) + '&n=' + option.index + '&c=' + pending.id + '&g=' + generation + '&t=' + asked;
	io.fetch(url, { method: 'POST', headers: { Authorization: 'tma ' + initData }, body: comment }).then(function (response) {
		sending = false;
		if (response.ok) {
			if (binding.desk) {
				var answeredUrl = new URL(location.href);
				if (!answeredUrl.searchParams.has('r')) answeredUrl.searchParams.set('r', '');
				var letter = letters[tabOf(option)];
				answeredUrl.searchParams.set('c', letter ? letter + ': ' + option.tab : option.tab);
				history.replaceState(null, '', answeredUrl.href);
			}
			vote = { label: option.label, comment: comment && comment.replace(/\s+/g, ' ') };
			final = true;
			setTimeout(function () { app.close(); }, STORED.close);
			setTimeout(function () { say(labels.chosen); }, STORED.left);
			if (!expired) actions.morph(tabOf(option));
			return;
		}
		refused = { 400: labels.viewChanged, 401: labels.viewExpired, 404: labels.viewGone, 409: labels.viewChanged, 410: labels.closed }[response.status] || '';
		unsent = !refused;
		bottom();
	}, function () {
		sending = false;
		unsent = true;
		bottom();
	});
}
function choiceActions() {
	var bar = element('footer');
	bar.id = 'actions';
	bar.hidden = true;
	var row = element('div', 'action-row');
	var pick = element('button', 'confirm');
	var change = element('button');
	var form = element('form');
	var submit = element('button', 'confirm');
	var cancel = element('button', '', labels.cancel);
	var fields = element('div', 'action-row');
	var own = element('p', 'own');
	var said = element('div', 'said');
	var active = null;
	var draft = null;
	var drawn = null;
	pick.type = change.type = cancel.type = 'button';
	submit.type = 'submit';
	row.append(pick, own, change);
	fields.append(submit, cancel);
	form.append(fields);
	bar.append(row, form, said);
	// The width the tab row needs for all its tabs, the check of a choice and, 24 px apart, each button
	// at its longest text, so neither a tab nor Sending changes the size of a button and a choice stays
	// on its side of the page. The row of an own choice takes the place of the first button. Endless
	// without a tab row.
	function room() {
		var list = document.querySelector('#tabs [role="tablist"]');
		if (!list) return Infinity;
		var gauge = row.cloneNode(true);
		var names = binding.options.map(nameOf);
		gauge.classList.add('gauge');
		gauge.children[0].textContent = names.map(named.bind(null, labels.choose)).concat(labels.viewSending).join('\n');
		if (vote && !final) gauge.children[1].append(element('span', '', named(labels.voted, nameOf(votedOption(vote)))));
		gauge.children[2].textContent = names.map(named.bind(null, labels.chooseChanged)).join('\n');
		view.append(gauge);
		var widths = Array.from(gauge.children).map(function (node) { return node.getBoundingClientRect().width; });
		var first = Math.max(widths[0], widths[1]);
		bar.style.setProperty('--pick', first + 'px');
		bar.style.setProperty('--change', widths[2] + 'px');
		var width = list.getBoundingClientRect().width + (list.querySelector('[data-chosen]') ? 0 : CHECK);
		bar.style.setProperty('--tabs', width + 'px');
		width += 24 + first + 8 + widths[2] + 24;
		gauge.remove();
		return width;
	}
	function draftOf(option) {
		if (drafts[option.index]) return drafts[option.index];
		var field = element('textarea');
		field.maxLength = ${CHOICE_LIMITS.comment};
		field.placeholder = labels.changePrompt;
		field.setAttribute('aria-label', labels.changePrompt);
		field.value = votedComment(option);
		field.required = !field.value;
		field.rows = 1;
		field.addEventListener('input', edited);
		drafts[option.index] = { option: option, field: field, open: false };
		return drafts[option.index];
	}
	function edited() {
		forget();
		bottom();
	}
	function textOf(draft) {
		return draft.field.value.trim();
	}
	function changed(draft) {
		return textOf(draft) !== votedComment(draft.option);
	}
	function update(option, live) {
		if (final) return showFinal();
		active = option;
		draft = option && draftOf(option);
		var mine = !!option && !!vote && vote.label === option.label;
		var kept = !!draft && textOf(draft) !== '' && changed(draft);
		bar.hidden = !option || !(live || kept || mine);
		view.classList.toggle('typing', !bar.hidden && live && draft.open);
		if (bar.hidden) return;
		if (draft.field.parentNode !== form) {
			form.querySelectorAll('textarea').forEach(function (other) { other.remove(); });
			form.prepend(draft.field);
		}
		var name = nameOf(option);
		var sent = sending && pending.index === option.index;
		pick.textContent = sent && !draft.open ? labels.viewSending : named(labels.choose, name);
		change.textContent = named(labels.chooseChanged, name);
		submit.textContent = sent && draft.open ? labels.viewSending : named(changed(draft) && !textOf(draft) ? labels.choose : labels.confirmChanged, name);
		form.hidden = live ? !draft.open : !kept;
		row.hidden = !form.hidden;
		fields.hidden = change.hidden = !live;
		pick.hidden = mine;
		own.hidden = !mine;
		if (mine) drawVote(name, []);
		said.hidden = row.hidden || !mine || !said.firstChild;
		pick.disabled = change.disabled = cancel.disabled = sending;
		draft.field.readOnly = sending || !live;
		submit.disabled = sending || !changed(draft);
		bar.classList.toggle('sending', sent);
		fit();
	}
	function showFinal() {
		bar.hidden = row.hidden = own.hidden = false;
		bar.classList.remove('sending');
		view.classList.remove('typing');
		form.hidden = pick.hidden = change.hidden = true;
		drawVote(choiceName(vote), pickLines(othersPicks()));
		said.hidden = !said.firstChild;
		fit();
	}
	function drawVote(name, lines) {
		if (drawn === vote) return;
		drawn = vote;
		own.replaceChildren(element('span', '', named(labels.voted, name)));
		said.replaceChildren();
		if (vote.comment) said.append(element('p', 'comment', '\u201c' + vote.comment + '\u201d'));
		if (lines.length === 0) return;
		var others = element('div', 'others');
		others.append.apply(others, lines);
		said.append(others);
	}
	// What the size of the window decides: how far the pressed button slides to the place of the row
	// that follows it, the middle below the page and the right end beside the tabs, and the fade over
	// a text that scrolls.
	function fit() {
		var pressed = form.hidden ? pick : submit;
		var room = pressed.parentNode.offsetWidth - pressed.offsetWidth;
		bar.style.setProperty('--slide', (view.classList.contains('beside') ? room : room / 2) + 'px');
		said.classList.remove('scrolls');
		said.classList.toggle('scrolls', said.scrollHeight > said.clientHeight + 1);
	}
	// Shows the stored choice and lets the pressed button turn into its row, from the place and size it
	// has by now, while the tab at index takes the colour and the check. The view stands in its last
	// state at once, and each part only plays its way there, once: first the row, then what it says.
	function morph(index) {
		var from = bar.classList.contains('sending') && (form.hidden ? pick : submit).getBoundingClientRect();
		var before = tabButtons().map(lookOf);
		var list = document.getElementById('picks');
		if (list) list.remove();
		bottom();
		markChosen(index);
		if (still.matches || !own.animate) return;
		var glide = { duration: STORED.morph, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' };
		var late = { delay: STORED.morph / 4, duration: STORED.morph * 3 / 4, easing: 'ease-out', fill: 'backwards' };
		var to = own.getBoundingClientRect();
		if (from && from.width > 0) {
			var x = (from.left + from.right - to.left - to.right) / 2;
			var y = (from.top + from.bottom - to.top - to.bottom) / 2;
			var inset = Math.max(0, (to.height - from.height) / 2) + 'px ' + Math.max(0, (to.width - from.width) / 2) + 'px';
			own.animate([
				{ transform: 'translate(' + x + 'px, ' + y + 'px)', clipPath: 'inset(' + inset + ' round 22px)', backgroundColor: 'color-mix(in srgb, var(--choice-success) 55%, var(--background))' },
				{ transform: 'none', clipPath: 'inset(0px 0px round 22px)', backgroundColor: getComputedStyle(own).backgroundColor }
			], glide);
		}
		[own.firstChild, said].forEach(function (part) { part.animate([{ opacity: 0 }, { opacity: 1 }], late); });
		pop(own, '::before', 'translateY(-2px) rotate(-45deg)');
		tabButtons().forEach(function (button, position) {
			var after = lookOf(button);
			button.animate([{ transform: 'translateX(' + (before[position].left - after.left) + 'px)', backgroundColor: before[position].color }, { transform: 'none', backgroundColor: after.color }], glide);
			if (position === index) pop(button, '::after', 'translateY(-1px) rotate(-45deg)');
		});
	}
	function lookOf(button) {
		return { left: button.getBoundingClientRect().left, color: getComputedStyle(button).backgroundColor };
	}
	function pop(node, check, place) {
		node.animate([{ transform: place + ' scale(0)' }, { transform: place + ' scale(1)' }], { delay: STORED.morph / 4, duration: STORED.morph * 3 / 4, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)', fill: 'backwards', pseudoElement: check });
	}
	pick.addEventListener('click', function () { choose(active); });
	change.addEventListener('click', function () {
		draft.open = true;
		edited();
		draft.field.focus();
	});
	cancel.addEventListener('click', function () {
		draft.open = false;
		edited();
		change.focus();
	});
	form.addEventListener('submit', function (event) {
		event.preventDefault();
		if (changed(draft)) choose(active, textOf(draft) || undefined);
	});
	return { node: bar, update: update, fit: fit, morph: morph, room: room() };
}

function check() {
	if (expired) return;
	if (Date.now() < expiresAt) return arm();
	expired = true;
	frames = [];
	failures.clear();
	view.classList.remove('beside');
	state(labels.viewExpired);
	keepDrafts();
}
function arm() {
	clearTimeout(timer);
	timer = setTimeout(check, Math.min(${LONGEST_TIMER}, Math.max(0, expiresAt - Date.now())));
}
// Every comment typed so far, under the name of its option, once the tabs are gone.
function keepDrafts() {
	var bar = element('footer');
	bar.id = 'actions';
	Object.keys(drafts).forEach(function (index) {
		var draft = drafts[index];
		var text = draft.field.value.trim();
		if (final || !text || text === votedComment(draft.option)) return;
		draft.field.readOnly = true;
		bar.append(element('p', 'hint', named(labels.chooseChanged, nameOf(draft.option))), draft.field);
	});
	if (bar.firstChild) view.append(bar);
}
function comeBack() {
	if (document.visibilityState === 'hidden') return;
	check();
	Array.from(failures.values()).forEach(function (run) { run(); });
}

function dark() {
	return !!app && app.colorScheme === 'dark';
}
function applyTheme() {
	root.classList.toggle('dark', dark());
	themed.forEach(function (name) { root.style.removeProperty('--' + name); });
	var vars = themeBlocks(theme, dark());
	themed = Object.keys(vars);
	themed.forEach(function (name) { root.style.setProperty('--' + name, vars[name]); });
}
function tintHeader() {
	try {
		if (!app.isVersionAtLeast('6.9')) return;
		var paint = document.createElement('canvas').getContext('2d');
		paint.fillStyle = getComputedStyle(document.body).backgroundColor;
		paint.fillRect(0, 0, 1, 1);
		app.setHeaderColor('rgb(' + Array.from(paint.getImageData(0, 0, 1, 1).data.subarray(0, 3)).join(', ') + ')');
	} catch (error) {}
}
function resolved() {
	var style = getComputedStyle(root);
	return resolveVars(VARS.concat(themed), function (name) { return style.getPropertyValue('--' + name); });
}
function sendPage(entry) {
	entry.frame.contentWindow.postMessage({ type: 'view-page', html: pagePrefix(resolved(), dark(), entry.raw, tabs.length > 1, entry.script) + resolveMedia(entry.page, entry.urls) }, '*');
	entry.frame.contentWindow.postMessage({ type: 'view-enlarge', label: labels.viewEnlarge }, '*');
	sendShown(entry);
}
function sendShown(entry) {
	if (entry.frame.contentWindow) entry.frame.contentWindow.postMessage({ type: 'view-shown', shown: entry.index === current }, '*');
}
function sendTheme(entry) {
	if (!entry.raw) entry.frame.contentWindow.postMessage({ type: 'view-theme', css: themeCss(resolved(), dark()) }, '*');
}
function place(entry) {
	if (entry && entry.frame.contentWindow) entry.frame.contentWindow.postMessage({ type: 'view-position', top: scrolled }, '*');
}
// Pages with as many pictures share one grid: each picture takes the height of its tallest version,
// so the same picture starts at the same height in all of them. A page with --script keeps its layout.
function align() {
	frames.forEach(function (entry) {
		if (!entry.rows) return;
		var alike = frames.filter(function (other) { return other.rows && other.rows.length === entry.rows.length; });
		var grid = entry.rows.map(function (_, row) { return Math.max.apply(null, alike.map(function (other) { return other.rows[row]; })); });
		if (JSON.stringify(grid) === entry.grid) return;
		entry.grid = JSON.stringify(grid);
		entry.frame.contentWindow.postMessage({ type: 'view-grid', rows: grid }, '*');
	});
}

function shownEntry() {
	return frames.find(function (entry) { return entry.index === current; });
}
function showNotice() {
	var entry = shownEntry();
	var nodes = notices[current] || (entry && entry.line) || [];
	notice.replaceChildren.apply(notice, nodes);
	notice.hidden = nodes.length === 0;
}
function note(index, nodes) {
	notices[index] = nodes;
	showNotice();
}
function noteBlocked(index, href) {
	note(index, [placed(labels.viewLinkBlocked, '{address}', addressText(href))]);
}

// What stands for an image or video that did not load. Its URL lives MEDIA_LIFE, and after that
// only a new launch of the view loads it. One that failed again although the host answered is gone.
function lostLine(place, load, gone) {
	if (Date.now() >= mediaUntil) return [labels.viewMediaOld];
	return gone ? [labels.viewMediaGone] : [labels.viewMediaError, reloadButton(place, load)];
}
function showLost(entry, gone) {
	entry.line = entry.lost.size ? lostLine(entry, function () { findLost(entry); }, gone) : null;
	showNotice();
}
// Asks again for the media a page lacks and puts what came into the page, which stays as it is.
function findLost(entry) {
	var indexes = Array.from(entry.lost);
	entry.lost.clear();
	entry.line = [labels.viewLoading];
	showNotice();
	Promise.all(indexes.map(probeAgain)).then(function (urls) {
		if (expired) return;
		indexes.forEach(function (index, at) {
			if (!urls[at]) return entry.lost.add(index);
			entry.frame.contentWindow.postMessage({ type: 'view-media', from: pageSource(entry.urls[index], index), to: urls[at] }, '*');
			entry.urls[index] = urls[at];
		});
		showLost(entry, urls.indexOf('') < 0);
	});
}

function frameSearch(entry) {
	return '?' + entry.index;
}
function restorePage(entry) {
	entry.frame.contentWindow.location.replace('/frame' + frameSearch(entry));
}
function awaitPage(entry) {
	entry.ready = false;
	clearTimeout(entry.timer);
	entry.timer = setTimeout(function () {
		if (entry.ready || frames.indexOf(entry) < 0) return;
		if (!entry.restored) {
			entry.restored = true;
			restorePage(entry);
			return;
		}
		var button = element('button', '', labels.viewRestore);
		button.type = 'button';
		button.addEventListener('click', function () {
			note(entry.index, null);
			restorePage(entry);
		});
		note(entry.index, [labels.viewLeft, button]);
	}, AWAY);
}

function pageMessage(event) {
	if (!event.data) return;
	if (event.data.type === 'view-leave') {
		var left = frames.find(function (candidate) { return frameSearch(candidate) === event.data.frame; });
		if (left) awaitPage(left);
		return;
	}
	var entry = frames.find(function (candidate) { return candidate.frame.contentWindow === event.source; });
	if (!entry) return;
	if (event.data.type === 'view-ready') {
		entry.ready = true;
		sendPage(entry);
		if (scrolled > 0) place(entry);
	}
	if (event.data.type === 'view-form') note(entry.index, [labels.viewFormBlocked]);
	if (event.data.type === 'view-unsaved') noteBlocked(entry.index, String(event.data.name));
	if (event.data.type === 'view-link') followLink(entry, String(event.data.href));
	if (event.data.type === 'view-picture') {
		if (entry.index !== current || performance.now() < quiet || !/^(data:image\/|https:)/.test(event.data.src)) return;
		if (!entry.script || (tapped() && document.activeElement === entry.frame)) enlarge(event.data, function () {
			if (!entry.frame.contentWindow) return;
			entry.frame.focus({ preventScroll: true });
			entry.frame.contentWindow.postMessage({ type: 'view-focus' }, '*');
		});
	}
	if (event.data.type === 'view-media') {
		var index = entry.urls.findIndex(function (url, i) { return url !== undefined && pageSource(url, i) === event.data.src; });
		if (index < 0) return;
		entry.lost.add(index);
		showLost(entry);
	}
}
function tapped() {
	return !!navigator.userActivation && navigator.userActivation.isActive;
}
function followLink(entry, href) {
	var link = pageLink(href);
	if (!link) return noteBlocked(entry.index, href);
	if (entry.index !== current || (entry.script && !tapped())) return note(entry.index, [build(linkNode(link, [addressText(link.href)]))]);
	openLink(link);
}
function blockedNavigation(event) {
	if (shownEntry() && event.effectiveDirective === 'frame-src') noteBlocked(current, event.blockedURI);
}

function copyContact(index, href) {
	var address = href.replace(/^[^:]+:/, '').split('?')[0];
	(navigator.clipboard ? navigator.clipboard.writeText(address) : Promise.reject()).then(
		function () { note(index, [placed(labels.viewCopied, '{address}', addressText(address))]); },
		function () { noteBlocked(index, href); }
	);
}

function openContact(href) {
	var index = current;
	if (app.platform === 'ios') return copyContact(index, href);
	var left = false;
	var leave = function () { left = true; };
	window.addEventListener('blur', leave);
	document.addEventListener('visibilitychange', leave);
	location.href = href;
	setTimeout(function () {
		window.removeEventListener('blur', leave);
		document.removeEventListener('visibilitychange', leave);
		if (!left) copyContact(index, href);
	}, AWAY);
}

function openLink(node) {
	note(current, null);
	if (node.contact) openContact(node.href);
	else if (node.telegram) app.openTelegramLink(node.href);
	else app.openLink(node.href);
}

// A node of the Markdown, diff and context functions as DOM: text nodes and a fixed set of
// elements. A link carries its address for a long press, and a tap opens it through Telegram, so
// the shell never navigates. An image shows a destination of the tab's media map as its probed URL,
// and one on another host over https; any other shows its alt text. images is { urls, map } for a
// Markdown tab, and nothing for a context.
function build(node, images) {
	if (typeof node === 'string') return document.createTextNode(node);
	if (TAGS.indexOf(node.t) < 0) return document.createTextNode('');
	if (node.t === 'img') {
		var source = imageSource(node.src, images);
		if (source === undefined) return element('span', 'muted', node.alt || '');
		var index = imageIndex(node.src, images.map);
		return picture('image', source, node.alt || '', function () { return index === undefined ? online(source) : probeAgain(index); });
	}
	var made = document.createElement(node.t);
	if (node.k && CLASSES.indexOf(node.k) > -1) made.className = node.k;
	if (node.t === 'pre' || node.k === 'wide' || node.k === 'diff') made.tabIndex = 0;
	if (node.t === 'a') {
		made.className = 'link';
		made.href = node.href;
		made.addEventListener('click', function (event) {
			event.preventDefault();
			openLink(node);
		});
	}
	if (node.t === 'ol' && node.start) made.start = node.start;
	if (node.open) made.open = true;
	(node.c || []).forEach(function (child) { made.append(build(child, images)); });
	return made;
}

var io = {
	fetch: function (url, init) {
		var controller = new AbortController();
		setTimeout(function () { controller.abort(); }, REQUEST.deadline);
		return fetch(url, Object.assign({ signal: controller.signal }, init));
	},
	sleep: function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); },
	now: function () { return Date.now(); },
};
// The address of an image on another site once the host answers, or '' while it does not.
function online(source) {
	return io.fetch('/api/version').then(function (response) { return response.ok ? source : ''; }, function () { return ''; });
}
// The URL of each media index a text names, once its first byte arrived, '' without an answer, or
// null for an object the host lacks. The host waits up to 10 s for a media object its view
// committed, on this request and on every later load of it, so one ask covers a late key; an
// object that stays missing comes back as the placeholder image.
function probeAgain(index) {
	probes[index] = io.fetch(media[index], { headers: { Range: 'bytes=0-0' } }).then(
		function (response) {
			if (!response.ok) return '';
			return response.headers.get('Content-Type') === 'image/svg+xml' ? null : media[index];
		},
		function () { return ''; }
	);
	return probes[index];
}
function probeAll(indexes) {
	return Promise.all(indexes.map(function (index) {
		return typeof media[index] === 'string' ? probes[index] || probeAgain(index) : undefined;
	})).then(function (found) {
		var urls = [];
		indexes.forEach(function (index, position) { if (found[position] !== undefined) urls[index] = found[position] || ''; });
		return urls;
	});
}

// An image or video at src: a video plays inline with the native controls and loads its metadata
// alone until played. One that does not load, or has no src, is the placeholder image with a line
// below it whose button asks again() for a src. gone says that the host answered such an ask, so
// a further failure is final until the image has loaded once.
function picture(kind, src, alt, again, gone) {
	var shown = document.createElement(src && kind === 'video' ? 'video' : 'img');
	if (shown.tagName === 'IMG') shown.alt = alt;
	else ['controls', 'playsinline', 'preload'].forEach(function (name) { shown.setAttribute(name, name === 'preload' ? 'metadata' : ''); });
	if (src) {
		shown.addEventListener(kind === 'video' ? 'loadedmetadata' : 'load', function () { gone = false; });
		shown.addEventListener('error', function () { shown.replaceWith(picture(kind, '', alt, again, gone)); });
	}
	shown.src = src || PLACEHOLDER;
	if (src) return shown;
	var line = element('div', 'notice');
	line.append.apply(line, lostLine(shown, function () {
		line.replaceChildren(labels.viewLoading);
		again().then(function (found) {
			line.remove();
			shown.replaceWith(picture(kind, found, alt, again, found !== ''));
		});
	}, gone));
	var parts = document.createDocumentFragment();
	parts.append(shown, line);
	return parts;
}

// A picture over the whole view, under Telegram's Back. It shows the place shot.x, shot.y first,
// both from 0 to 1, at twice shot.width, its width in the tab: that reads well on a phone. Past
// 1000 px it opens only a quarter larger. It never opens above its own size, nor smaller than the
// whole picture fits. One finger scrolls it, two zoom it, and a tap closes it.
function enlarge(shot, closed) {
	if (document.getElementById('view-large')) return;
	var layer = element('dialog');
	var box = element('div');
	var image = element('img');
	var bar = element('footer');
	var map = element('figure');
	var small = element('img');
	var part = element('i');
	var button = element('button');
	var back = app.BackButton;
	var spot = { x: Math.min(1, Math.max(0, Number(shot.x) || 0)), y: Math.min(1, Math.max(0, Number(shot.y) || 0)) };
	var share = (Number(shot.width) || 0) / window.innerWidth;
	var opened = performance.now();
	var fitted = '';
	var scale = 1;
	var pinch = null;
	var from = null;
	var moved = false;
	function shut() { layer.close(); }
	// Shows the visible part on the map. A turn of the phone scrolls the box before fit() runs, so
	// the place to keep counts only at the size it was fitted for.
	function mark() {
		var seen = box.getBoundingClientRect();
		var whole = image.getBoundingClientRect();
		var left = Math.max(0, (seen.left - whole.left) / whole.width);
		var right = Math.min(1, (seen.right - whole.left) / whole.width);
		var top = Math.max(0, (seen.top - whole.top) / whole.height);
		var bottom = Math.min(1, (seen.bottom - whole.top) / whole.height);
		if (fitted === box.clientWidth + ' ' + box.clientHeight) spot = { x: (left + right) / 2, y: (top + bottom) / 2 };
		part.style.inset = [top, 1 - right, 1 - bottom, left].map(function (side) { return side * 100 + '%'; }).join(' ');
	}
	// Draws the picture at a scale with its place x, y at the point left, top of the screen.
	function zoom(wanted, x, y, left, top) {
		scale = Math.min(2, Math.max(wanted, Math.min(1, box.clientWidth / image.naturalWidth, box.clientHeight / image.naturalHeight)));
		image.style.width = image.naturalWidth * scale + 'px';
		image.style.height = image.naturalHeight * scale + 'px';
		var now = image.getBoundingClientRect();
		box.scrollLeft += now.left + x * now.width - left;
		box.scrollTop += now.top + y * now.height - top;
		mark();
	}
	function fit() {
		if (!image.naturalWidth) return;
		fitted = box.clientWidth + ' ' + box.clientHeight;
		var before = share * window.innerWidth;
		var width = Math.min(image.naturalWidth, Math.max(before * 1.25, Math.min(before * 2, 1000)));
		var seen = box.getBoundingClientRect();
		zoom(width / image.naturalWidth, spot.x, spot.y, seen.left + seen.width / 2, seen.top + seen.height / 2);
	}
	// A scroll that one finger began ends with the second one, because the box stops scrolling.
	function touch(event) {
		var two = event.touches.length === 2 && image.naturalWidth > 0;
		box.style.overflow = two ? 'hidden' : '';
		if (!two) { pinch = null; return; }
		if (event.cancelable) event.preventDefault();
		var a = event.touches[0];
		var b = event.touches[1];
		var x = (a.clientX + b.clientX) / 2;
		var y = (a.clientY + b.clientY) / 2;
		var span = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
		if (pinch) return zoom(pinch.scale * span / pinch.span, pinch.x, pinch.y, x, y);
		var now = image.getBoundingClientRect();
		pinch = { scale: scale, span: span, x: (x - now.left) / now.width, y: (y - now.top) / now.height };
	}
	layer.id = 'view-large';
	layer.setAttribute('aria-label', shot.alt || labels.viewEnlarge);
	box.tabIndex = 0;
	image.alt = shot.alt || '';
	image.draggable = false;
	map.setAttribute('aria-hidden', 'true');
	button.type = 'button';
	button.setAttribute('aria-label', labels.viewShrink);
	button.append(icon('M4 10h6V4M10 10 3 3M20 14h-6v6M14 14l7 7'));
	map.append(small, part);
	bar.append(map, button);
	box.append(image);
	layer.append(box, bar);
	document.body.append(layer);
	layer.showModal();
	var loaded = loading(box);
	image.addEventListener('load', function () {
		loaded();
		fit();
	});
	image.addEventListener('error', function () {
		loaded();
		map.remove();
		image.replaceWith(element('p', 'state', labels.viewMediaError));
	});
	image.src = small.src = shot.src;
	new ResizeObserver(fit).observe(box);
	['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (name) { box.addEventListener(name, touch, { passive: false }); });
	box.addEventListener('scroll', mark, { passive: true });
	box.addEventListener('wheel', function (event) {
		if (event.deltaX || box.scrollHeight > box.clientHeight) return;
		event.preventDefault();
		box.scrollLeft += event.deltaY;
	}, { passive: false });
	box.addEventListener('pointerdown', function (event) {
		moved = !event.isPrimary;
		from = { x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop };
		if (event.pointerType === 'mouse') box.setPointerCapture(event.pointerId);
	});
	box.addEventListener('pointermove', function (event) {
		if (!from || !event.buttons) return;
		if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > 10) moved = true;
		if (event.pointerType === 'mouse') box.scrollTo(from.left + from.x - event.clientX, from.top + from.y - event.clientY);
	});
	box.addEventListener('pointercancel', function () { moved = true; });
	// The second tap of a double tap that opened the picture keeps it open.
	box.addEventListener('click', function () { if (!moved && performance.now() - opened > 350) shut(); });
	button.addEventListener('click', shut);
	layer.addEventListener('keydown', function (event) { event.stopPropagation(); });
	layer.addEventListener('close', function () {
		layer.remove();
		if (closed) closed();
		if (!back) return;
		back.offClick(shut);
		back.hide();
	});
	if (!back) return;
	back.onClick(shut);
	back.show();
}

// A gallery as one figure per item, its caption as a text node.
function drawGallery(items) {
	var list = element('div', 'gallery');
	items.forEach(function (item) {
		var figure = element('figure');
		figure.append(picture(item.kind, item.src, item.caption, function () { return probeAgain(item.index); }));
		if (item.caption) figure.append(element('figcaption', '', item.caption));
		list.append(figure);
	});
	enlargePictures(list, labels.viewEnlarge, enlarge);
	return list;
}

function fill(panel, content, index) {
	if (typeof content.diff === 'string') {
		panel.append(build({ t: 'div', k: 'diff', c: diffLines(content.diff) }));
		return;
	}
	if (Array.isArray(content.gallery)) {
		var indexes = [];
		content.gallery.forEach(function (item) { if (item && typeof item.media === 'number' && indexes.indexOf(item.media) < 0) indexes.push(item.media); });
		var drawn = loading(panel);
		probeAll(indexes).then(function (urls) {
			drawn();
			if (!expired) panel.append(drawGallery(galleryItems(content.gallery, urls)));
		});
		return;
	}
	var text = typeof content.markdown === 'string' ? content.markdown : typeof content.page === 'string' ? content.page : null;
	if (text === null) {
		panel.append(element('p', 'state', labels.viewError));
		return;
	}
	// A page names its media as media:<index> in its text; a Markdown tab keeps its source and maps
	// each image destination to its index.
	var page = typeof content.page === 'string';
	var map = !page && content.media && typeof content.media === 'object' ? content.media : {};
	var loaded = loading(panel);
	probeAll(page ? mediaIndexes(text) : mapIndexes(map)).then(function (urls) {
		loaded();
		if (expired) return;
		if (page) {
			var frame = document.createElement('iframe');
			frame.setAttribute('sandbox', SANDBOX);
			frame.setAttribute('allow', 'fullscreen *; clipboard-write *; autoplay *; web-share *');
			frame.setAttribute('allowfullscreen', '');
			var entry = { frame: frame, page: content.page, urls: urls, lost: new Set(), line: null, raw: content.raw === true, script: content.script === true, index: index, ready: false, restored: false, timer: 0 };
			urls.forEach(function (url, media) { if (!url) entry.lost.add(media); });
			frame.addEventListener('load', function () {
				if (entry.ready) place(entry);
				else awaitPage(entry);
			});
			frames.push(entry);
			showLost(entry);
			frame.src = '/frame' + frameSearch(entry);
			panel.classList.add('page');
			panel.append(frame);
		} else {
			var notes = build({ t: 'div', k: 'markdown', c: markdownBlocks(content.markdown) }, { urls: urls, map: map });
			panel.append(notes);
			enlargePictures(notes, labels.viewEnlarge, enlarge);
		}
	});
}

function icon(shape) {
	var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	[['width', '18'], ['height', '18'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2.25'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']].forEach(function (pair) { svg.setAttribute(pair[0], pair[1]); });
	path.setAttribute('d', shape);
	svg.append(path);
	return svg;
}

// The question above the pill row: its first two lines, the text flowing around a chevron button
// at the top right. A tap on the button or the folded text slides the rest in, pushing the page
// down; a second tap on the button or Escape, also from a page, slides it out. A question of two lines shows whole and has no button.
function unfold(row, stage, nodes) {
	var button = element('button');
	button.id = 'ask';
	button.type = 'button';
	button.setAttribute('aria-label', labels.question);
	button.setAttribute('aria-controls', 'question');
	button.setAttribute('aria-expanded', 'false');
	button.append(icon('m6 9 6 6 6-6'));
	var text = build({ t: 'div', k: 'context', c: nodes });
	var fold = element('div', 'fold');
	fold.append(button, text);
	var box = element('section');
	box.id = 'question';
	box.tabIndex = -1;
	box.setAttribute('aria-label', labels.question);
	box.append(fold);
	var open = function () { return box.classList.contains('open'); };
	// The links and sideways scrollers of the folded text take no focus, so Tab stays off the hidden
	// part; focus inside it moves to the chevron.
	function reach(folded) {
		text.querySelectorAll('.link').forEach(function (link) { link.tabIndex = folded ? -1 : 0; });
		text.querySelectorAll('pre, .wide').forEach(function (block) {
			block.tabIndex = folded ? -1 : 0;
		});
		if (folded && text.contains(document.activeElement)) button.focus({ preventScroll: true });
	}
	// The middle of each line of the text, from its top, without the text of closed details. Runs less
	// than half a line apart, such as code or a sub beside a word, share a line, and the lowest counts.
	function lines() {
		var half = parseFloat(getComputedStyle(fold).lineHeight) / 2;
		var top = text.getBoundingClientRect().top;
		var kinds = window.NodeFilter;
		var words = document.createTreeWalker(text, kinds.SHOW_ELEMENT | kinds.SHOW_TEXT, function (node) {
			var shut = node.parentNode.tagName === 'DETAILS' && !node.parentNode.open && node.tagName !== 'SUMMARY';
			return shut ? kinds.FILTER_REJECT : node.nodeType === 3 ? kinds.FILTER_ACCEPT : kinds.FILTER_SKIP;
		});
		var range = document.createRange();
		var middles = [];
		while (words.nextNode()) {
			range.selectNodeContents(words.currentNode);
			Array.from(range.getClientRects()).forEach(function (rect) { if (rect.width > 0) middles.push((rect.top + rect.bottom) / 2 - top); });
		}
		var found = [];
		var first = -Infinity;
		middles.sort(function (a, b) { return a - b; }).forEach(function (middle) {
			if (middle - first < half) found.pop();
			else first = middle;
			found.push(middle);
		});
		return found;
	}
	// Whole when the body, without the button beside its first line, takes two lines at most. Else it
	// folds to the end of its second line.
	function measure() {
		if (open() || box.classList.contains('closing')) return;
		box.classList.add('whole');
		if (lines().length > 2) {
			box.classList.remove('whole');
			fold.style.transition = 'none';
			fold.style.setProperty('--end', Math.round(lines()[1] + parseFloat(getComputedStyle(fold).lineHeight) / 2) + 'px');
			fold.getBoundingClientRect();
			fold.style.transition = '';
		}
		reach(!box.classList.contains('whole'));
		if (box.classList.contains('whole') && document.activeElement === button) box.focus({ preventScroll: true });
	}
	// Slides the fold from its height to the other state's height. While it closes the text stays
	// whole and unmasked, so it slides out instead of vanishing first; the folded look comes at the end.
	function show(wanted) {
		if (wanted === open()) return;
		var from = fold.getBoundingClientRect().height;
		fold.style.transition = 'none';
		fold.style.height = '';
		box.classList.remove('closing');
		box.classList.toggle('open', wanted);
		button.setAttribute('aria-expanded', String(wanted));
		reach(!wanted);
		if (!wanted) fold.scrollTop = 0;
		var to = fold.getBoundingClientRect().height;
		if (still.matches || Math.abs(from - to) < 1) {
			fold.style.transition = '';
			measure();
			return;
		}
		if (!wanted) box.classList.add('closing');
		fold.style.height = from + 'px';
		fold.getBoundingClientRect();
		fold.style.transition = '';
		fold.style.height = to + 'px';
	}
	// Ends a slide once no slide of the height runs: the end of one that a later slide replaced
	// ends nothing.
	fold.addEventListener('transitionend', function (event) {
		if (event.target !== fold || event.propertyName !== 'height') return;
		if (fold.getAnimations().some(function (animation) { return animation.transitionProperty === 'height'; })) return;
		fold.style.height = '';
		box.classList.remove('closing');
		measure();
	});
	button.addEventListener('click', function () { show(!open()); });
	// A tap anywhere on the folded text opens it, except on a link, which opens its target; a
	// selection made in it keeps it folded.
	fold.addEventListener('click', function (event) {
		if (open() || box.classList.contains('whole') || button.contains(event.target) || event.target.closest('.link')) return;
		event.preventDefault();
		event.stopPropagation();
		var selection = window.getSelection();
		if (selection && !selection.isCollapsed && text.contains(selection.anchorNode)) return;
		show(true);
	}, true);
	fold.addEventListener('keydown', function (event) {
		if (open() || box.classList.contains('whole') || event.key !== 'Enter' || !event.target.closest || !event.target.closest('.link')) return;
		event.preventDefault();
		event.stopPropagation();
		show(true);
	}, true);
	fold.addEventListener('scroll', function () {
		if (!open() && !box.classList.contains('closing')) fold.scrollTop = 0;
	});
	document.addEventListener('keydown', function (event) {
		if (event.key !== 'Escape' || !open() || document.getElementById('view-large')) return;
		event.preventDefault();
		show(false);
	}, true);
	window.addEventListener('message', function (event) {
		if (!event.data || event.data.type !== 'view-escape') return;
		if (frames.some(function (entry) { return entry.frame.contentWindow === event.source; })) show(false);
	});
	if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(box);
	else window.addEventListener('resize', measure);
	(row.isConnected ? row : stage).before(box);
	measure();
}

function draw(answer) {
	if (expired) return;
	expiresAt = answer.expiresAt;
	arm();
	media = answer.media;
	generation = answer.generation;
	mediaUntil = Date.now() + MEDIA_LIFE;
	tabs = answer.view.tabs;
	takeQuestion(answer);
	var parts = [];
	if (answer.view.title) {
		document.title = answer.view.title;
		parts.push(element('h1', 'title', answer.view.title));
	}
	var buttons = [];
	var named = tabs.findIndex(function (tab) { return tab.label === wanted || (start && tabKey(tab.label) === start[2]); });
	var roled = tabs.some(function (tab) { return tab.role !== undefined; });
	letters = optionLetters(tabs);
	var recommendation = roled ? tabs.findIndex(function (tab) { return tab.recommended === true; }) : legacyTab(tabs, recommended);
	var selection = roled ? optionNamed(tabs, letters, chosen) : legacyTab(tabs, chosen);
	var mine = vote ? tabOf(votedOption(vote)) : -1;
	var matched = roled || annotated ? [mine, selection, named, recommendation] : [mine, named, selection];
	var initial = matched.find(function (index) { return index >= 0; });
	current = initial === undefined ? 0 : initial;
	var strip = element('div');
	strip.id = 'panels';
	var videos = [];
	function mark(index) {
		current = index;
		buttons.forEach(function (button, position) { button.setAttribute('aria-selected', String(position === index)); });
		if (buttons[index]) buttons[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
		place(shownEntry());
		frames.forEach(sendShown);
		videos.forEach(function (show, position) { show(position === index); });
		showNotice();
		bottom();
	}
	// A pill, a key and a tap jump to the tab; only a swipe moves the strip through the tabs between.
	function select(index) {
		if (index < 0 || index >= tabs.length) return;
		stay = 0;
		mark(index);
		strip.scrollTo({ left: index * strip.clientWidth, behavior: 'instant' });
	}
	function step(key) {
		select((current + (key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length);
	}
	function move(key) {
		step(key);
		if (buttons[current]) buttons[current].focus({ preventScroll: true });
	}
	var row = element('nav');
	row.id = 'tabs';
	if (tabs.length > 1 || letters.join('')) {
		var list = element('div');
		list.setAttribute('role', 'tablist');
		tabs.forEach(function (tab, index) {
			var button = element('button');
			if (letters[index]) {
				button.classList.add('lead');
				button.append(element('b', '', letters[index]), ' ');
			}
			button.append(element('span', '', tab.label));
			if (index === recommendation) button.setAttribute('data-recommended', '');
			button.type = 'button';
			button.setAttribute('role', 'tab');
			button.addEventListener('click', function () { select(index); });
			buttons.push(button);
			list.append(button);
		});
		row.append(list);
		parts.push(row);
	}
	tabs.forEach(function (tab, index) {
		var panel = element('section', 'panel');
		strip.append(panel);
		videos.push(tabVideos(panel));
		fill(panel, tab.content, index);
	});
	hint = element('p', 'hint');
	notice = element('div', 'notice');
	notice.setAttribute('role', 'status');
	notice.hidden = true;
	var stage = element('div');
	stage.id = 'stage';
	stage.append(strip, notice);
	parts.push(stage, hint);
	view.replaceChildren.apply(view, parts);
	markChosen(selection);
	if (typeof ResizeObserver === 'function') new ResizeObserver(arrange).observe(stage);
	else window.addEventListener('resize', arrange);
	showQuestion();
	if (answer.context) {
		unfold(row, stage, contextNodes(answer.context));
	} else if (legacyText) {
		unfold(row, stage, legacyNodes(legacyText, query.getAll('l')));
	} else if (ref) {
		// The view of a question that shows no context yet: its button comes once the context shows,
		// with the binding that comes with it. Until then its actions stay hidden. The own choice then
		// opens its tab, unless another one was opened meanwhile.
		var first = current;
		var askQuestion = function () {
			fetchContext(viewUrl, viewInit, io).then(function (late) {
				if (expired || !stage.isConnected) return;
				if (!late) return say(labels.viewLate, reloadButton('question', function () {
					say(labels.viewLoading);
					askQuestion();
				}));
				unfold(row, stage, contextNodes(late.context));
				takeQuestion(late);
				showQuestion();
				if (vote && current === first) select(tabOf(votedOption(vote)));
				bottom();
			});
		};
		askQuestion();
	}
	strip.scrollLeft = current * strip.clientWidth;
	mark(current);
	// A swipe scrolls the strip from panel to panel; content that scrolls sideways scrolls first.
	// A key that a field of the page keeps may still scroll the strip; it stays on its tab until
	// the next gesture or tab change.
	var stay = 0;
	['wheel', 'touchstart', 'pointerdown'].forEach(function (name) {
		strip.addEventListener(name, function () { stay = 0; }, { capture: true, passive: true });
	});
	// The scroll of a gesture can come before the message that ends the stay, so the page answers
	// whether it still holds the key, after every message it sent before.
	function follow() {
		if (performance.now() < stay) {
			var entry = shownEntry();
			if (entry && entry.frame.contentWindow) entry.frame.contentWindow.postMessage({ type: 'view-held' }, '*');
			return;
		}
		var index = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth));
		if (index !== current && index >= 0 && index < tabs.length) mark(index);
	}
	strip.addEventListener('scroll', follow, { passive: true });
	window.addEventListener('resize', function () { strip.scrollLeft = current * strip.clientWidth; });
	if (tabs.length < 2) return;
	document.addEventListener('keydown', function (event) {
		var key = navigationKey(event, strip);
		if (!key) return;
		event.preventDefault();
		move(key);
	});
	// Keys count from any page of the view; a tap and a position only from the shown one.
	window.addEventListener('message', function (event) {
		var entry = frames.find(function (candidate) { return candidate.frame.contentWindow === event.source; });
		var data = event.data;
		if (!entry || !data) return;
		var side = data.key === 'ArrowLeft' || data.key === 'ArrowRight';
		if (data.type === 'view-key' && side) move(data.key);
		if (data.type === 'view-rows' && !entry.script && Array.isArray(data.rows) && data.rows.length <= 1000 && data.rows.every(function (row) { return row >= 0 && row < 1e6; })) {
			entry.rows = data.rows;
			entry.grid = null;
			align();
		}
		if (entry.index !== current) return;
		if (data.type === 'view-tap' && side) {
			quiet = performance.now() + 500;
			step(data.key);
		}
		if (data.type === 'view-free') {
			stay = 0;
			follow();
		}
		if (data.type === 'view-stay') {
			stay = performance.now() + 500;
			strip.scrollLeft = current * strip.clientWidth;
		}
		if (data.type === 'view-position' && typeof data.top === 'number' && data.top >= 0) {
			scrolled = data.top;
			frames.forEach(function (other) { if (other !== entry) place(other); });
		}
	});
}

applyTheme();
document.addEventListener('visibilitychange', comeBack);
window.addEventListener('pageshow', function (event) { if (event.persisted) comeBack(); });
window.addEventListener('message', pageMessage);
document.addEventListener('securitypolicyviolation', blockedNavigation);
if (app) {
	try { app.ready(); app.expand(); } catch (error) {}
	if (['ios', 'android', 'android_x'].indexOf(app.platform) > -1 && typeof app.isVersionAtLeast === 'function' && app.isVersionAtLeast('8.0')) {
		try { app.requestFullscreen(); } catch (error) {}
	}
	try { app.disableVerticalSwipes(); } catch (error) {}
	tintHeader();
	bottom();
	app.onEvent('themeChanged', function () {
		applyTheme();
		tintHeader();
		frames.forEach(sendTheme);
	});
	app.onEvent('activated', comeBack);
}
var viewUrl = '/api/view?v=' + encodeURIComponent(viewId || '') + (ref ? '&q=' + encodeURIComponent(ref) : '');
var viewInit = { headers: { Authorization: 'tma ' + initData } };
function load() {
	view.replaceChildren();
	var loaded = loading(view);
	fetchRetry(viewUrl, viewInit, io).then(function (response) {
		if (response.status === 401) return state(labels.viewExpired);
		if (response.status === 404) return state(labels.viewGone);
		if (!response.ok) return state(labels.viewError, reloadButton('view', load));
		return response.json().then(draw);
	}).catch(function () {
		state(labels.viewError, reloadButton('view', load));
	}).then(loaded);
}
if (!app) state(labels.viewError, reloadButton('view', function () { location.reload(); }));
else if (!initData || !viewId) state(labels.viewOutside);
else load();
`;

export const SHELL_SCRIPT = `\n(function () {\n'use strict';\n${SHELL_LIB}${SHELL_MAIN}})();\n`;

let hashed: Promise<string> | undefined;
export function shellScriptHash(): Promise<string> {
	hashed ??= crypto.subtle.digest('SHA-256', new TextEncoder().encode(SHELL_SCRIPT)).then((digest) => `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`);
	return hashed;
}

export const shellPolicy = (origin: string, hash: string) =>
	`default-src 'none'; script-src '${hash}' https://telegram.org; style-src 'unsafe-inline'; img-src https: data: ${origin}; media-src data: ${origin}; font-src data:; connect-src 'self'; frame-src 'self'; form-action 'none'; base-uri 'none'; object-src 'none'`;

export const dataBlock = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

export function shellPage(options: { labels: Labels; theme?: CssVars | undefined }): string {
	const { labels } = options;
	const shown = {
		viewRecommended: labels.viewRecommended,
		viewSelected: labels.viewSelected,
		viewGone: labels.viewGone,
		viewExpired: labels.viewExpired,
		viewChanged: labels.viewChanged,
		viewError: labels.viewError,
		viewLate: labels.viewLate,
		viewLinkBlocked: labels.viewLinkBlocked,
		viewFormBlocked: labels.viewFormBlocked,
		viewCopied: labels.viewCopied,
		viewLeft: labels.viewLeft,
		viewRestore: labels.viewRestore,
		viewLoading: labels.viewLoading,
		viewSending: labels.viewSending,
		viewRetry: labels.viewRetry,
		viewUnsent: labels.viewUnsent,
		viewOutside: labels.viewOutside,
		viewMediaError: labels.viewMediaError,
		viewMediaOld: labels.viewMediaOld,
		viewMediaGone: labels.viewMediaGone,
		viewEnlarge: labels.viewEnlarge,
		viewShrink: labels.viewShrink,
		choose: labels.choose,
		chooseChanged: labels.chooseChanged,
		confirmChanged: labels.confirmChanged,
		changePrompt: labels.changePrompt,
		cancel: labels.cancel,
		chosen: labels.chosen,
		voted: labels.voted,
		closed: labels.closed,
		question: labels.question,
	};
	return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title></title>
<style>${STYLE}</style>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
</head>
<body>
<main id="view"></main>
<script type="application/json" id="labels">${dataBlock(shown)}</script>
<script type="application/json" id="theme">${dataBlock(options.theme ?? {})}</script>
<script>${SHELL_SCRIPT}</script>
</body>
</html>
`;
}
