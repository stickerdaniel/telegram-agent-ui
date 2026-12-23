import type { Labels } from '../core/types.ts';
import { dataBlock, declarations } from '../view/shell.ts';
import type { CssVars } from '../view/theme.ts';
import { SEAL_SCRIPT } from './seal.ts';
import { SESSION_SCRIPT } from './session.ts';

const own = (...blocks: (Record<string, string> | undefined)[]) =>
	Object.entries(Object.assign({}, ...blocks) as Record<string, string>)
		.map(([name, value]) => `--${name}: ${value};`)
		.join(' ');

const pageStyle = (theme: CssVars = {}) => `
:root { ${declarations('light')} ${own(theme.theme, theme.light)} color-scheme: light; }
:root.dark { ${declarations('dark')} ${own(theme.theme, theme.dark)} color-scheme: dark; }
body { margin: 0; background: var(--background); color: var(--foreground); font: 16px/1.4 system-ui, -apple-system, sans-serif; }
main { max-width: 560px; margin: 0 auto; padding: 16px; }
[hidden] { display: none; }
h1 { margin: 0; font-size: 24px; line-height: 1.2; }
h1, p, label { overflow-wrap: anywhere; }
fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
label { display: block; margin: 0 0 12px; }
input { display: block; box-sizing: border-box; width: 100%; min-height: 44px; margin: 4px 0 0; padding: 0 12px; border: 1px solid var(--input); border-radius: var(--radius); background: var(--secondary); color: var(--foreground); font: inherit; }
button { min-height: 44px; padding: 0 20px; border: 0; border-radius: var(--radius); background: var(--primary); color: var(--primary-foreground); font: inherit; }
button:disabled { opacity: 0.55; }
input:focus-visible, button:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
#asker, #left, #note { color: var(--muted-foreground); }
`;

const PAGE_SCRIPT = String.raw`
import { VALUE_LENGTH } from './seal.js';
import { isFinal, openSession } from './session.js';

const $ = (id) => document.getElementById(id);
const labels = JSON.parse($('labels').textContent);
const filled = (label, values) => label.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));

function telegram(event, data = {}) {
	if (window.TelegramWebviewProxy) window.TelegramWebviewProxy.postEvent(event, JSON.stringify(data));
	else if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: event, eventData: data }), 'https://web.telegram.org');
}

function colour() {
	let given = {};
	try {
		given = JSON.parse(new URLSearchParams(location.hash.slice(1)).get('tgWebAppThemeParams') ?? '{}') ?? {};
	} catch {}
	const root = document.documentElement;
	const colours = Object.entries(given).filter(([name, value]) => /^[a-z_]+$/.test(name) && /^#[0-9a-f]{6}$/i.test(value));
	for (const [name, value] of colours) root.style.setProperty('--tg-theme-' + name.replaceAll('_', '-'), value);
	const background = Object.fromEntries(colours).bg_color;
	const [red, green, blue] = background ? [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16)) : [];
	const dark = background ? 0.299 * red + 0.587 * green + 0.114 * blue < 128 : matchMedia('(prefers-color-scheme: dark)').matches;
	root.classList.toggle('dark', dark);
}

function duration(minutes) {
	const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
	const parts = [];
	if (hours > 0) parts.push(filled(labels.secretHours, { count: hours }));
	if (rest > 0 || hours === 0) parts.push(filled(labels.secretMinutes, { count: rest }));
	return parts.join(' ');
}

function words(view, request) {
	const kept = (label) => (request ? label + ' ' + labels.secretKept : label);
	switch (view.name) {
		case 'loading':
			return labels.secretLoading;
		case 'sending':
			return labels.secretSending;
		case 'unknown':
			return labels.secretUnknown;
		case 'offline':
			return kept(labels.secretOffline);
		case 'done':
			return labels.secretDone;
		case 'used':
			return filled(labels.secretUsed, { time: new Date(view.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
		case 'expired':
			return view.unanswered ? labels.secretUnanswered : labels.secretExpired;
		case 'denied':
			return labels.secretDenied;
		case 'outside':
			return labels.secretOutside;
		case 'error':
			return { network: kept(labels.secretNetwork), busy: labels.secretBusy, rejected: kept(labels.secretRejected), large: labels.secretLarge }[view.reason];
		default:
			return '';
	}
}

const inputs = new Map();

function fieldOf(field) {
	const label = document.createElement('label');
	const input = document.createElement('input');
	label.textContent = field.optional ? filled(labels.secretOptional, { label: field.label }) : field.label;
	input.type = field.secret ? 'password' : 'text';
	input.name = field.name;
	input.required = !field.optional;
	input.autocomplete = field.numeric ? 'one-time-code' : 'off';
	if (field.numeric) input.inputMode = 'numeric';
	input.setAttribute('autocapitalize', 'none');
	input.setAttribute('autocorrect', 'off');
	input.spellcheck = false;
	input.addEventListener('input', () => {
		input.setCustomValidity(input.value.length > VALUE_LENGTH ? filled(labels.secretTooLong, { count: VALUE_LENGTH }) : '');
		telegram('web_app_setup_closing_behavior', { need_confirmation: true });
		session.edited();
	});
	inputs.set(field.name, input);
	label.append(input);
	return label;
}

function showLeft() {
	const minutes = Math.floor(session.left() / 60000);
	$('left').textContent = minutes < 1 ? labels.secretLastMinute : filled(labels.secretLeft, { time: duration(minutes) });
}

let built = false;
function build(request) {
	built = true;
	$('title').textContent = request.title;
	$('reason').textContent = request.reason;
	$('asker').textContent = request.asker ? filled(labels.secretAsker, { asker: request.asker }) : '';
	$('note').textContent = filled(labels.secretNote, { time: duration(request.minutes) });
	$('fields').append(...request.fields.map(fieldOf));
	showLeft();
	setInterval(showLeft, 1000);
}

function draw(view, request) {
	const final = isFinal(view);
	if (request && !built) build(request);
	if (final && built) {
		for (const input of inputs.values()) input.value = '';
		telegram('web_app_setup_closing_behavior', { need_confirmation: false });
	}
	$('form').hidden = final || !request;
	$('close').hidden = !final || view.name === 'outside';
	$('fields').disabled = $('send').disabled = view.name === 'sending';
	$('send').textContent = ['error', 'offline', 'unknown'].includes(view.name) ? labels.secretAgain : labels.secretSend;
	$('status').textContent = words(view, request);
}

colour();
$('close').textContent = labels.secretClose;
$('close').addEventListener('click', () => telegram('web_app_close'));
$('form').addEventListener('submit', (event) => {
	event.preventDefault();
	void session.submit(Object.fromEntries([...inputs].flatMap(([name, input]) => (input.value ? [[name, input.value]] : []))));
});
const session = openSession(location, draw);
telegram('web_app_ready');
telegram('web_app_expand');
`;

const secretLabels = (labels: Labels) => Object.fromEntries(Object.entries(labels).filter(([name]) => name.startsWith('secret')));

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
<main>
<form id="form" autocomplete="off" hidden>
<h1 id="title"></h1>
<p id="reason"></p>
<p id="asker"></p>
<p id="left"></p>
<fieldset id="fields"></fieldset>
<p id="note"></p>
<button id="send"></button>
</form>
<p id="status" role="status"></p>
<button id="close" type="button" hidden></button>
</main>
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
