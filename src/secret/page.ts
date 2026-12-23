import type { Labels } from '../core/types.ts';
import { dataBlock, declarations } from '../view/shell.ts';
import type { CssVars } from '../view/theme.ts';
import { SEAL_SCRIPT } from './seal.ts';
import { SESSION_SCRIPT } from './session.ts';

function own(...blocks: (Record<string, string> | undefined)[]): string {
	const vars: Record<string, string> = Object.assign({}, ...blocks);
	const brand = Object.hasOwn(vars, 'primary') ? { 'choice-primary': 'var(--primary)', 'choice-on-primary': 'var(--primary-foreground)' } : {};
	return Object.entries({ ...brand, ...vars })
		.map(([name, value]) => `--${name}: ${value};`)
		.join(' ');
}

const inset = (side: 'top' | 'right' | 'bottom' | 'left') => `calc(var(--tg-safe-area-inset-${side}, 0px) + var(--tg-content-safe-area-inset-${side}, 0px))`;

const pageStyle = (theme: CssVars = {}) => `
:root { ${declarations('light')} --choice-primary: #1b8fcd; --choice-on-primary: #fff; --choice-success: #32983d; --choice-neutral: var(--secondary); ${own(theme.theme, theme.light)} color-scheme: light; }
:root.dark { ${declarations('dark')} --choice-primary: #3b6ec1; --choice-on-primary: #fff; --choice-success: #319e31; --choice-neutral: #362e39; ${own(theme.theme, theme.dark)} color-scheme: dark; }
:root {
	--quiet: color-mix(in srgb, var(--foreground) 66%, var(--background));
	--chip: color-mix(in srgb, var(--foreground) 8%, var(--secondary));
	--ease: cubic-bezier(0.23, 1, 0.32, 1);
}
*, *::before, *::after { box-sizing: border-box; }
html { height: 100%; background: var(--background); -webkit-text-size-adjust: 100%; }
body { position: fixed; top: var(--shift, 0px); left: 0; right: 0; height: var(--room, 100%); margin: 0; overflow: hidden; container-type: size; background: var(--background); color: var(--foreground); font: 16px/1.5 system-ui, -apple-system, sans-serif; overflow-wrap: anywhere; }
h1, p, ul { margin: 0; padding: 0; }
[hidden] { display: none !important; }
#view { height: 100%; max-width: 560px; margin: 0 auto; padding: ${inset('top')} ${inset('right')} ${inset('bottom')} ${inset('left')}; }
#status { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
[data-state="loading"] #status { position: static; width: auto; height: 100%; margin: 0; clip-path: none; display: grid; place-items: center; color: var(--quiet); animation: appear 160ms ease 300ms backwards; }
@keyframes appear { from { opacity: 0; } }
#form { display: flex; flex-direction: column; height: 100%; }
#page { min-height: 0; padding: 14px 12px 8px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; scroll-padding: 6px 0 20px; }
#meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 16px; margin-bottom: 16px; padding: 0 4px; font-size: 15px; line-height: 24px; }
#asker { flex: 1 1 200px; display: flex; gap: 8px; min-width: 0; font-weight: 500; }
#asker b { flex: none; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--choice-neutral); font-size: 14px; font-weight: 700; line-height: 1; }
#left { flex: none; color: var(--quiet); }
#title { padding: 0 4px; font-size: 26px; font-weight: 700; letter-spacing: -0.012em; line-height: 1.18; text-wrap: balance; }
#title:focus { outline: none; }
#reason { margin-top: 6px; padding: 0 4px; color: var(--quiet); font-size: 16px; line-height: 22px; }
#stack, #receipt { display: grid; grid-template-columns: minmax(0, 1fr); gap: 3px; margin-top: 18px; }
#stack > *, #receipt > * { --top: 6px; --bottom: 6px; border-radius: var(--top) var(--top) var(--bottom) var(--bottom); background: var(--secondary); }
#stack > :first-child, #receipt > :first-child { --top: 20px; }
#stack > :last-child, #receipt > :last-child { --bottom: 20px; }
#stack { transition: opacity 160ms ease; }
[data-state="sending"] #stack { opacity: 0.55; }
.field { position: relative; display: grid; grid-template-columns: minmax(0, 1fr); }
.field:focus-within { z-index: 1; }
.field > * { grid-column: 1; grid-row: 1; }
.field label { z-index: 1; align-self: start; padding: 10px 16px 0; color: var(--quiet); font-size: 13px; font-weight: 500; line-height: 18px; pointer-events: none; }
.field input { width: 100%; min-height: 64px; margin: 0; padding: calc(var(--label, 28px) + 2px) 16px 11px; border: 0; border-radius: inherit; background: none; color: inherit; font: 17px/22px system-ui, -apple-system, sans-serif; -webkit-appearance: none; appearance: none; -webkit-tap-highlight-color: transparent; }
.field input:focus { outline: none; }
.field:has(input:focus) { outline: 2px solid var(--ring); outline-offset: 2px; }
.field:has(input[aria-invalid="true"]) { outline-color: var(--destructive); }
.field input:-webkit-autofill { -webkit-text-fill-color: var(--foreground); caret-color: var(--foreground); box-shadow: inset 0 0 0 100px var(--secondary); }
.field:has(.show:not([hidden])) :is(label, input) { padding-right: 60px; }
.field:has(.show[aria-pressed="true"]) input { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 16px; }
.field input[inputmode="numeric"] { font-variant-numeric: tabular-nums; letter-spacing: 0.06em; }
.wrong { padding: 0 16px 10px; color: var(--destructive); font-size: 13px; line-height: 18px; }
.field > .wrong { grid-row: 2; }
.show { z-index: 1; place-self: center end; display: grid; place-items: center; width: 44px; height: 44px; margin: 0 8px 0 0; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--quiet); cursor: pointer; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
.show span { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--chip); transition: transform 160ms var(--ease); }
.show:active span { transform: scale(0.94); }
.show:focus { outline: none; }
.show:focus-visible span { outline: 2px solid var(--ring); outline-offset: 2px; }
.show .slash { stroke-dasharray: 1 3; stroke-dashoffset: 1.2; transition: stroke-dashoffset 160ms var(--ease); }
.show .cut { stroke: var(--chip); stroke-width: 6; }
.show[aria-pressed="true"] { color: var(--foreground); }
.show[aria-pressed="true"] .slash { stroke-dashoffset: 0; }
#receipt { list-style: none; }
#receipt li { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 52px; padding: 10px 16px; font-size: 16px; line-height: 22px; }
#receipt span { flex: none; display: flex; align-items: center; gap: 8px; color: var(--quiet); font-size: 15px; }
#receipt [data-sent]::after { content: ''; width: 11px; height: 6px; border: solid var(--choice-success); border-width: 0 0 2px 2px; transform: translateY(-2px) rotate(-45deg); }
#note { margin-top: 10px; padding: 0 16px; color: var(--quiet); font-size: 13px; line-height: 18px; }
#bar { position: relative; z-index: 2; flex: none; padding: 10px 12px 12px; background: var(--background); }
#bar::before { content: ''; position: absolute; inset: auto 0 100%; height: 16px; background: linear-gradient(to top, var(--background), transparent); opacity: 0; pointer-events: none; }
.more + #bar::before { opacity: 1; }
#alert { margin-bottom: 10px; padding: 9px 14px; border-radius: 12px; background: color-mix(in srgb, var(--destructive) 14%, var(--background)); font-size: 15px; line-height: 20px; }
#bar button { position: relative; isolation: isolate; display: block; width: 100%; min-height: 44px; margin: 0; padding: 8px; border: 0; border-radius: 999px; overflow: hidden; background: var(--choice-neutral); color: var(--foreground); font: 600 15px/1.2 system-ui, -apple-system, sans-serif; cursor: pointer; transition: transform 160ms var(--ease), opacity 160ms ease; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
#bar button:active { transform: scale(0.98); }
#bar button:focus { outline: none; }
#bar button:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
#bar #send { background: var(--choice-primary); color: var(--choice-on-primary); }
#send[aria-disabled="true"] { opacity: 0.55; }
#send::before { content: ''; position: absolute; z-index: -1; inset: 0; background: var(--choice-primary); transform: scaleX(0); transform-origin: 0 50%; }
[data-state="sending"] #bar #send { background: color-mix(in srgb, var(--choice-primary) 66%, #000); opacity: 1; cursor: default; transform: none; outline: none; }
[data-state="sending"] #send::before { transform: scaleX(0.86); transition: transform 1600ms var(--ease); }
[data-state="sending"][data-full] #send::before { transform: none; transition-duration: 160ms; }
@container (max-height: 300px) {
	#alert { margin-bottom: 8px; padding: 6px 12px; font-size: 13px; line-height: 18px; }
}
@container (max-height: 240px) and (min-width: 480px) {
	#view { max-width: none; }
	#form { flex-direction: row; }
	#page { flex: 1; min-width: 0; }
	#bar { flex: 0 0 min(40%, 280px); align-self: flex-end; padding-left: 0; }
	#bar::before { content: none; }
}
@media (prefers-reduced-motion: reduce) {
	#bar button, .show span, .show .slash, #send::before { transition: none !important; }
	#bar button:active, .show:active span { transform: none; }
}
`;

const PAGE_SCRIPT = String.raw`
import { VALUE_LENGTH } from './seal.js';
import { isFinal, openSession } from './session.js';

const TELEGRAM_WEB = 'https://web.telegram.org';
const SIDES = ['top', 'right', 'bottom', 'left'];
const FILL = 200;

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const labels = JSON.parse($('labels').textContent);
const filled = (label, values) => label.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));

const framed = window.parent !== window;
const inTelegram = framed || Boolean(window.TelegramWebviewProxy);
function telegram(event, data = {}) {
	if (window.TelegramWebviewProxy) window.TelegramWebviewProxy.postEvent(event, JSON.stringify(data));
	else if (framed) window.parent.postMessage(JSON.stringify({ eventType: event, eventData: data }), TELEGRAM_WEB);
}

function insets(area, sizes) {
	for (const side of SIDES) if (Number.isFinite(sizes[side])) root.style.setProperty('--tg-' + area + '-inset-' + side, sizes[side] + 'px');
}
const hears = {
	theme_changed: (data) => colour(data.theme_params),
	safe_area_changed: (data) => insets('safe-area', data),
	content_safe_area_changed: (data) => insets('content-safe-area', data),
};
function receiveEvent(event, data) {
	if (Object.hasOwn(hears, event) && data) hears[event](data);
}
window.TelegramGameProxy = { receiveEvent };
window.Telegram = { WebView: { receiveEvent } };
addEventListener('message', ({ origin, data }) => {
	if (origin !== TELEGRAM_WEB) return;
	try {
		const { eventType, eventData } = JSON.parse(data);
		receiveEvent(eventType, eventData);
	} catch {}
});

const bright = (colour) => [0.299, 0.587, 0.114].reduce((sum, share, at) => sum + share * parseInt(colour.slice(1 + 2 * at, 3 + 2 * at), 16), 0) >= 128;
const darkScheme = matchMedia('(prefers-color-scheme: dark)');
const given = {};
function colour(theme) {
	for (const [name, value] of Object.entries(theme ?? {})) if (/^[a-z_]+$/.test(name) && /^#[0-9a-f]{6}$/i.test(value)) given[name] = value.toLowerCase();
	for (const [name, value] of Object.entries(given)) root.style.setProperty('--tg-theme-' + name.replaceAll('_', '-'), value);
	const { bg_color: back, text_color: text = '#808080', secondary_bg_color: second, section_bg_color: section } = given;
	if (second && second === back) root.style.setProperty('--tg-theme-secondary-bg-color', section && section !== back ? section : 'color-mix(in srgb, ' + text + ' 12%, ' + back + ')');
	root.classList.toggle('dark', back ? !bright(back) : darkScheme.matches);
	tint();
}
function tint() {
	const paint = document.createElement('canvas').getContext('2d');
	paint.fillStyle = getComputedStyle(document.body).backgroundColor;
	paint.fillRect(0, 0, 1, 1);
	const color = '#' + Array.from(paint.getImageData(0, 0, 1, 1).data.subarray(0, 3), (part) => part.toString(16).padStart(2, '0')).join('');
	for (const part of ['header', 'background', 'bottom_bar']) telegram('web_app_set_' + part + '_color', { color });
}
function launchTheme() {
	try {
		return JSON.parse(new URLSearchParams(location.hash.slice(1)).get('tgWebAppThemeParams'));
	} catch {
		return undefined;
	}
}

const visual = window.visualViewport;
function place() {
	if (!visual || Math.abs(visual.scale - 1) > 0.01) return;
	root.style.setProperty('--room', visual.height + 'px');
	root.style.setProperty('--shift', visual.offsetTop + 'px');
}
function reveal() {
	document.activeElement?.closest('.field')?.scrollIntoView({ block: 'nearest' });
}
function shade() {
	const { scrollHeight, scrollTop, clientHeight } = $('page');
	$('page').classList.toggle('more', scrollHeight - scrollTop - clientHeight > 6);
}
function settle() {
	for (const { node, label } of fields) node.style.setProperty('--label', label.offsetHeight + 'px');
	reveal();
	shade();
}
const sizes = new ResizeObserver(() => requestAnimationFrame(settle));

function duration(minutes) {
	const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
	const parts = [];
	if (hours > 0) parts.push(filled(labels.secretHours, { count: hours }));
	if (rest > 0 || hours === 0) parts.push(filled(labels.secretMinutes, { count: rest }));
	return parts.join(' ');
}

const fields = [];
let sent = [];
let stuck = false;
let guarded = false;

function wrongOf({ field, input }) {
	if (input.value.length > VALUE_LENGTH) return filled(labels.secretTooLong, { count: VALUE_LENGTH });
	return input.value || field.optional ? '' : labels.secretMissing;
}
function complain({ input, wrong }, text) {
	input.setAttribute('aria-invalid', String(text !== ''));
	wrong.textContent = text;
	wrong.hidden = text === '';
}
function show({ input, eye }, on) {
	const [from, to] = [input.selectionStart, input.selectionEnd];
	input.type = on ? 'text' : 'password';
	eye.setAttribute('aria-pressed', String(on));
	if (document.activeElement === input) input.setSelectionRange(from, to);
}
function conceal() {
	for (const entry of fields) if (entry.field.secret) show(entry, false);
}
function sync() {
	const typed = fields.some(({ input }) => input.value !== '');
	if (typed !== guarded) telegram('web_app_setup_closing_behavior', { need_confirmation: typed });
	guarded = typed;
	$('send').setAttribute('aria-disabled', String(stuck || $('view').dataset.state === 'sending' || fields.some(wrongOf)));
}

function fieldOf(field, index, all) {
	const node = $('field').content.firstElementChild.cloneNode(true);
	const [label, input, eye, wrong] = node.children;
	const entry = { field, node, label, input, eye, wrong };
	label.htmlFor = input.id = 'field-' + index;
	wrong.id = input.id + '-wrong';
	label.textContent = field.optional ? filled(labels.secretOptional, { label: field.label }) : field.label;
	input.name = field.name;
	input.setAttribute('aria-describedby', wrong.id);
	input.setAttribute('aria-required', String(!field.optional));
	const account = all.some(({ secret }) => secret) && field === all.find(({ secret, numeric }) => !secret && !numeric);
	input.autocomplete = field.numeric ? 'one-time-code' : field.secret ? 'current-password' : account ? 'username' : 'off';
	input.setAttribute('enterkeyhint', index < all.length - 1 ? 'next' : 'send');
	if (field.numeric) input.inputMode = 'numeric';
	else if (/mail/.test(field.name)) input.inputMode = 'email';
	input.addEventListener('input', () => {
		if (field.numeric && /^[\d\s-]*[\s-][\d\s-]*$/.test(input.value)) input.value = input.value.replace(/[\s-]/g, '');
		complain(entry, input.value.length > VALUE_LENGTH ? wrongOf(entry) : '');
		stuck = false;
		session.edited();
		sync();
	});
	input.addEventListener('change', sync);
	input.addEventListener('keydown', (event) => {
		const next = fields[index + 1];
		if (event.key !== 'Enter' || event.isComposing || !next) return;
		event.preventDefault();
		next.input.focus();
	});
	eye.hidden = !field.secret;
	if (field.secret) show(entry, false);
	eye.setAttribute('aria-label', filled(labels.secretShow, { label: field.label }));
	for (const press of ['pointerdown', 'mousedown']) eye.addEventListener(press, (event) => event.preventDefault());
	eye.addEventListener('click', () => show(entry, input.type === 'password'));
	return entry;
}

function showLeft() {
	const minutes = Math.floor(session.left() / 60000);
	const text = minutes < 1 ? labels.secretLastMinute : filled(labels.secretLeft, { time: duration(minutes) });
	if ($('left').textContent !== text) $('left').textContent = text;
}

function build(request) {
	const asker = request.asker ?? '';
	$('asker').hidden = !asker;
	$('asker').firstElementChild.textContent = Array.from(asker)[0]?.toUpperCase() ?? '';
	$('asker').lastElementChild.textContent = filled(labels.secretAsker, { asker });
	$('note').textContent = filled(labels.secretNote, { time: duration(request.minutes) });
	fields.push(...request.fields.map(fieldOf));
	$('stack').append(...fields.map(({ node }) => node));
	for (const { label } of fields) sizes.observe(label);
	showLeft();
	setInterval(showLeft, 1000);
}

function troubleOf(view) {
	switch (view.name) {
		case 'offline':
			return labels.secretUnsent;
		case 'unknown':
			return labels.secretUnknown;
		case 'error':
			return { busy: labels.secretBusy, rejected: labels.secretRejected, large: labels.secretLarge }[view.reason];
		default:
			return '';
	}
}

function noticeOf(view, request) {
	switch (view.name) {
		case 'done':
			return [labels.secretDone, labels.secretDoneNext, fields.map(({ field }) => (sent.includes(field.name) ? [field.label, labels.secretSent, true] : [field.label, labels.secretEmpty]))];
		case 'used':
			return [labels.secretUsed, labels.secretUsedNext, [[request?.title ?? '', filled(labels.secretUsedAt, { time: new Date(view.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })]]];
		case 'expired':
			return view.unanswered ? [labels.secretExpired, labels.secretUnanswered, []] : [labels.secretExpired, labels.secretExpiredNext, request ? [[request.title, labels.secretNotSent]] : []];
		case 'denied':
			return [labels.secretDenied, labels.secretDeniedNext, []];
		case 'outside':
			return [labels.secretOutside, labels.secretOutsideNext, []];
		case 'offline':
			return [labels.secretOffline, labels.secretOfflineNext, []];
		default:
			return [labels.secretNetwork, labels.secretNetworkNext, []];
	}
}

function lineOf([name, result, arrived = false]) {
	const line = document.createElement('li');
	const end = document.createElement('span');
	end.textContent = result;
	end.toggleAttribute('data-sent', arrived);
	line.append(name, end);
	return line;
}

function enter(node) {
	const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
	node.animate([{ opacity: 0, transform: still ? 'none' : 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
}

function title(text) {
	if ($('title').textContent === text) return;
	$('title').textContent = document.title = text;
	$('page').scrollTop = 0;
	$('title').focus({ preventScroll: true });
}

function paint(view, request) {
	const asks = Boolean(request) && !isFinal(view);
	const sending = view.name === 'sending';
	const trouble = asks ? troubleOf(view) : '';
	const [heading, next, lines] = asks ? [request.title, request.reason, []] : noticeOf(view, request);
	stuck = view.reason === 'large';
	$('view').dataset.state = view.name;
	$('status').textContent = sending ? labels.secretSending : '';
	$('form').hidden = false;
	for (const id of ['left', 'stack', 'send']) $(id).hidden = !asks;
	$('meta').hidden = !asks && !request?.asker;
	$('note').hidden = !asks || trouble !== '';
	$('stack').inert = sending;
	$('alert').hidden = trouble === '';
	$('alert').textContent = trouble && trouble + ' ' + labels.secretKept;
	$('send').textContent = sending ? labels.secretSending : trouble ? labels.secretAgain : labels.secretSend;
	$('close').hidden = !isFinal(view) || view.name === 'outside' || !inTelegram;
	$('reason').textContent = next;
	$('receipt').hidden = lines.length === 0;
	$('receipt').replaceChildren(...lines.map(lineOf));
	title(heading);
	if (sending) $('send').focus({ preventScroll: true });
	if (trouble) enter($('alert'));
	if (request && isFinal(view)) for (const id of ['title', 'reason', 'receipt']) enter($(id));
	sync();
	settle();
}

let drawn = '';
function draw(view, request) {
	const name = [view.name, view.reason, Boolean(request)].join();
	if (view.name === 'loading' || name === drawn) return;
	drawn = name;
	if (request && fields.length === 0) build(request);
	const filling = view.name === 'done' && $('view').dataset.state === 'sending';
	if (view.name === 'sending') conceal();
	if (isFinal(view)) for (const { input } of fields) input.value = '';
	if (!filling) return paint(view, request);
	$('view').dataset.full = '';
	setTimeout(() => paint(view, request), FILL);
}

function send() {
	const gap = fields.find(wrongOf);
	if (gap) {
		complain(gap, wrongOf(gap));
		gap.input.focus();
		return;
	}
	if (stuck) return;
	const values = fields.flatMap(({ field, input }) => (input.value ? [[field.name, input.value]] : []));
	if ($('view').dataset.state !== 'sending') sent = values.map(([name]) => name);
	void session.submit(Object.fromEntries(values));
}

$('status').textContent = labels.secretLoading;
$('close').textContent = labels.secretClose;
$('close').addEventListener('click', () => telegram('web_app_close'));
$('page').addEventListener('scroll', shade, { passive: true });
$('stack').addEventListener('focusin', reveal);
document.addEventListener('visibilitychange', () => {
	if (document.visibilityState === 'hidden') conceal();
});
$('form').addEventListener('submit', (event) => {
	event.preventDefault();
	send();
});
sizes.observe($('page'));
sizes.observe($('stack'));
addEventListener('resize', place);
visual?.addEventListener('resize', place);
visual?.addEventListener('scroll', place);
place();
colour(launchTheme());
darkScheme.addEventListener('change', () => colour());
telegram('web_app_ready');
telegram('web_app_expand');
telegram('web_app_setup_swipe_behavior', { allow_vertical_swipe: false });
for (const what of ['theme', 'safe_area', 'content_safe_area']) telegram('web_app_request_' + what);
const session = openSession(location, draw);
`;

const secretLabels = (labels: Labels) => Object.fromEntries(Object.entries(labels).filter(([name]) => name.startsWith('secret')));

const EYE = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><path d="M12 9.25a2.75 2.75 0 1 1 0 5.5 2.75 2.75 0 0 1 0-5.5Z"/><path class="slash cut" pathLength="1" d="m4.5 4.5 15 15"/><path class="slash" pathLength="1" d="m4.5 4.5 15 15"/></svg>`;

const pageHtml = (labels: Labels) => `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<title></title>
<link rel="stylesheet" href="/secret/page.css">
<script type="application/json" id="labels">${dataBlock(secretLabels(labels))}</script>
<script type="module" src="/secret/page.js"></script>
</head>
<body>
<main id="view" data-state="loading">
<p id="status" role="status"></p>
<form id="form" novalidate autocomplete="off" hidden>
<div id="page">
<div id="meta"><p id="asker"><b aria-hidden="true"></b><span></span></p><p id="left"></p></div>
<h1 id="title" tabindex="-1" aria-describedby="reason"></h1>
<p id="reason"></p>
<div id="stack"></div>
<ul id="receipt"></ul>
<p id="note"></p>
</div>
<div id="bar">
<p id="alert" role="alert" hidden></p>
<button id="send"></button>
<button id="close" type="button" hidden></button>
</div>
</form>
</main>
<template id="field"><div class="field"><label></label><input type="text" autocapitalize="none" autocorrect="off" spellcheck="false" aria-invalid="false"><button type="button" class="show"><span>${EYE}</span></button><p class="wrong" role="alert" hidden></p></div></template>
</body>
</html>
`;

export type PageFile = { type: string; body: string };

export function pageFiles(options: { labels: Labels; theme?: CssVars | undefined }): ReadonlyMap<string, PageFile> {
	const script = (body: string): PageFile => ({ type: 'text/javascript; charset=utf-8', body });
	return new Map([
		['', { type: 'text/html; charset=utf-8', body: pageHtml(options.labels) }],
		['/page.css', { type: 'text/css; charset=utf-8', body: pageStyle(options.theme) }],
		['/page.js', script(PAGE_SCRIPT)],
		['/session.js', script(SESSION_SCRIPT)],
		['/seal.js', script(SEAL_SCRIPT)],
	]);
}
