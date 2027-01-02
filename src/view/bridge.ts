export const NAVIGATION_KEY = `function scrolls(node, key) {
	var room = node.scrollWidth - node.clientWidth;
	var style = getComputedStyle(node);
	if (room <= 0 || !/auto|scroll/.test(style.overflowX)) return false;
	var left = node.scrollLeft + (style.direction === 'rtl' ? room : 0);
	return key === 'ArrowRight' ? left < room - 1 : left > 1;
}
function navigationKey(event, strip) {
	if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
	var target = event.composedPath()[0];
	if (target && (target.isContentEditable || (target.closest && target.closest('input, textarea, select, video, audio')))) return;
	if (target instanceof Element && target !== strip && scrolls(target, event.key)) return;
	return event.key;
}`;

export const TAB_VIDEOS = `function tabVideos(scope) {
	var shown = true;
	var running = new Set();
	scope.addEventListener('play', function (event) {
		if (shown || !(event.target instanceof HTMLVideoElement)) return;
		running.add(event.target);
		event.target.pause();
	}, true);
	return function (next) {
		if (next === shown) return;
		shown = next;
		scope.querySelectorAll('video').forEach(function (video) {
			if (!video.paused) running.add(video);
			video.pause();
			if (video.currentTime > 0) video.currentTime = 0;
			if (shown && (video.autoplay || running.has(video))) video.play().catch(function () {});
		});
		if (shown) running.clear();
	};
}`;

const CONTROLS = `a[href], area[href], button, input, select, textarea, label, summary, video, audio, iframe, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="slider"], [role="spinbutton"], [role="combobox"], [role="textbox"], [role="searchbox"], [role="treeitem"]`;

export const ENLARGE_PICTURES = `function enlargePictures(scope, label, open) {
	var host = document.createElement('div');
	host.style.cssText = 'all: initial !important; position: absolute !important; top: 0 !important; left: 0 !important; z-index: 2147483647 !important;';
	var root = host.attachShadow({ mode: 'open' });
	root.innerHTML = '<style>button { position: absolute; display: grid; place-items: center; width: 34px; height: 34px; padding: 0; border: 0; border-radius: 50%; background: rgb(54 46 57 / 88%); color: #fff; cursor: pointer; -webkit-tap-highlight-color: transparent; } button[hidden] { display: none; } button:focus-visible { outline: 2px solid var(--ring, #3b6ec1); outline-offset: 2px; }</style>';
	var buttons = new Map();
	var wait = 0;
	function drawn(image) {
		var box = image.getBoundingClientRect();
		var scale = Math[getComputedStyle(image).objectFit === 'cover' ? 'max' : 'min'](box.width / image.naturalWidth, box.height / image.naturalHeight);
		return { box: box, x: box.left + box.width / 2, y: box.top + box.height / 2, width: image.naturalWidth * scale, height: image.naturalHeight * scale };
	}
	function enlargeable(image) {
		var width = image.naturalWidth;
		if (width < 1000 || (image.naturalHeight >= width * 1.9 && width <= 1320 && width % 3 === 0)) return false;
		if (!/^(data:image\\/|https:)/.test(image.currentSrc) || image.closest('${CONTROLS}') || getComputedStyle(image).cursor === 'pointer') return false;
		var shown = drawn(image).width;
		return shown >= 120 && shown < width - 1;
	}
	function pictureAt(x, y) {
		var stack = document.elementsFromPoint(x, y).filter(function (node) { return node !== host; });
		var at = stack.findIndex(function (node) { return buttons.has(node); });
		return stack.slice(0, Math.max(at, 0)).every(function (node) { return node.contains(stack[at]); }) ? stack[at] : undefined;
	}
	function send(image, x, y) {
		open({ src: image.currentSrc, alt: image.alt, x: x, y: y, width: drawn(image).width });
	}
	function sendClicksOnIos() {}
	function add(image) {
		var button = document.createElement('button');
		button.type = 'button';
		button.setAttribute('aria-label', image.alt ? label + ': ' + image.alt : label);
		button.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3H3v6M3 3l7 7M21 21l-7-7M15 21h6v-6"/></svg>';
		button.addEventListener('click', function () { send(image, 0.5, 0.5); });
		image.addEventListener('click', sendClicksOnIos);
		root.append(button);
		buttons.set(image, button);
	}
	function place() {
		wait = 0;
		if (document.getElementById('view-large')) return;
		var images = Array.from(scope.querySelectorAll('img')).filter(enlargeable);
		buttons.forEach(function (button, image) {
			if (images.indexOf(image) > -1) return;
			button.remove();
			buttons.delete(image);
		});
		var origin = host.getBoundingClientRect();
		var bounds = scope.getBoundingClientRect();
		images.forEach(function (image) {
			if (!buttons.has(image)) add(image);
			var at = drawn(image);
			var x = Math.min(at.box.right, at.x + at.width / 2) - 25;
			var y = Math.max(at.y, Math.min(at.box.bottom, at.y + at.height / 2) - 25);
			var button = buttons.get(image);
			button.style.left = x - 17 - origin.left + 'px';
			button.style.top = y - 17 - origin.top + 'px';
			var onScreen = x >= 0 && x < innerWidth && y >= 0 && y < innerHeight;
			button.hidden = onScreen ? pictureAt(x, y) !== image : x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom;
		});
	}
	function soon() { wait = wait || window.requestAnimationFrame(place); }
	scope.addEventListener('click', function (event) {
		var image = pictureAt(event.clientX, event.clientY);
		if (!image || event.defaultPrevented || !event.target.contains(image)) return;
		var at = drawn(image);
		send(image, (event.clientX - at.x) / at.width + 0.5, (event.clientY - at.y) / at.height + 0.5);
	});
	scope.append(host);
	['load', 'scroll', 'toggle', 'transitionend', 'animationend', 'close'].forEach(function (name) { document.addEventListener(name, soon, { capture: true, passive: true }); });
	window.addEventListener('resize', soon);
	new window.ResizeObserver(soon).observe(scope);
	new window.MutationObserver(soon).observe(scope, { subtree: true, childList: true, attributes: true });
	soon();
}`;

export const PAGE_BRIDGE = `(function () {
'use strict';
${NAVIGATION_KEY}
${TAB_VIDEOS}
var showVideos = tabVideos(document);
var root = document.scrollingElement;
var last = new WeakMap();
var main = null;
var press = null;
var held = false;
var grid = null;
var sent = '';
var wait = 0;
var stretched = new Map();
var INTERACTIVE = '${CONTROLS}, [tabindex]';
function post(message) { parent.postMessage(message, '*'); }
function spread(down, event) { return Math.max(Math.hypot(event.screenX - down.x, event.screenY - down.y), Math.hypot(event.clientX - down.cx, event.clientY - down.cy)); }
function shown(node) {
	if (node.scrollHeight <= node.clientHeight || !/auto|scroll/.test(getComputedStyle(node).overflowY)) return 0;
	if (node.checkVisibility ? !node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : getComputedStyle(node).visibility !== 'visible') return 0;
	var box = node.getBoundingClientRect();
	var width = Math.min(box.right, innerWidth) - Math.max(box.left, 0);
	var height = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
	return width * 2 < innerWidth || height * 2 < innerHeight ? 0 : width * height;
}
function edge(event) {
	var target = event.composedPath()[0];
	if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return false;
	if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) || target.selectionStart === null || target.selectionStart !== target.selectionEnd) return false;
	var forward = (event.key === 'ArrowRight') === (getComputedStyle(target).direction !== 'rtl');
	return forward ? target.selectionEnd === target.value.length : target.selectionStart === 0;
}
function rootScrolls() {
	if (root.scrollHeight <= root.clientHeight) return false;
	var own = getComputedStyle(root).overflowY;
	var body = root.querySelector(':scope > body');
	var value = own === 'visible' && body ? getComputedStyle(body).overflowY : own;
	return value !== 'hidden' && value !== 'clip';
}
function mainScroller() {
	if (rootScrolls()) return root;
	if (!main || !main.isConnected || !shown(main)) {
		var best = 0;
		main = null;
		Array.prototype.forEach.call(document.querySelectorAll('*'), function (node) {
			var area = shown(node);
			if (area > best) { best = area; main = node; }
		});
	}
	return main;
}
function topOf(node, scroller) {
	return node.getBoundingClientRect().top + scroller.scrollTop - (scroller === root ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop);
}
function pictures(scroller) {
	return Array.prototype.filter.call(scroller.querySelectorAll('img, video'), function (node) {
		var box = node.getBoundingClientRect();
		return box.height > 0 && box.width * 2 > scroller.clientWidth;
	});
}
function widen(node, side, reach, goal) {
	node = node.closest('figure') || node;
	for (var round = 0; round < 2; round++) {
		var short = goal - reach();
		if (short < 0.5) return;
		if (!stretched.has(node)) stretched.set(node, node.getAttribute('style'));
		node.style.setProperty(side, parseFloat(getComputedStyle(node).getPropertyValue(side)) + short + 'px', 'important');
	}
}
function stretch(scroller, list) {
	if (!grid || grid.length !== list.length + 1) return;
	var goal = grid[0];
	widen(list[0], 'margin-top', function () { return topOf(list[0], scroller); }, goal);
	list.forEach(function (node, index) {
		goal += grid[index + 1];
		widen(node, 'margin-bottom', function () { return index + 1 < list.length ? topOf(list[index + 1], scroller) : scroller.scrollHeight; }, goal);
	});
}
function measure() {
	var scroller = mainScroller() || root;
	var y = scroller.scrollTop;
	var list = pictures(scroller);
	stretched.forEach(function (style, node) {
		if (style === null) node.removeAttribute('style');
		else node.setAttribute('style', style);
	});
	stretched.clear();
	var tops = list.map(function (node) { return topOf(node, scroller); }).concat(scroller.scrollHeight);
	var rows = list.length > 0 ? tops.map(function (top, index) { return index > 0 ? top - tops[index - 1] : top; }) : [];
	stretch(scroller, list);
	if (scroller.scrollTop !== y) scroller.scrollTo({ top: y, behavior: 'instant' });
	if (JSON.stringify(rows) !== sent) {
		sent = JSON.stringify(rows);
		post({ type: 'view-rows', rows: rows });
	}
}
function soon() {
	clearTimeout(wait);
	wait = setTimeout(measure, 0);
}
document.addEventListener('keydown', function (event) {
	var key = navigationKey(event);
	if (key) post({ type: 'view-key', key: key });
	else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
		if (!held) document.addEventListener('wheel', free, blocking);
		held = true;
		post({ type: 'view-stay' });
	}
	if (key || edge(event)) event.preventDefault();
});
var options = { capture: true, passive: true };
var blocking = { capture: true, passive: false };
function free() {
	if (!held) return;
	held = false;
	document.removeEventListener('wheel', free, blocking);
	post({ type: 'view-free' });
}
document.addEventListener('touchstart', free, options);
document.addEventListener('pointerdown', function (event) {
	free();
	press = event.isPrimary && event.button === 0 && getSelection().isCollapsed ? { id: event.pointerId, x: event.screenX, y: event.screenY, cx: event.clientX, cy: event.clientY, at: event.timeStamp, far: 0 } : null;
}, options);
document.addEventListener('pointermove', function (event) {
	if (press && event.pointerId === press.id) press.far = Math.max(press.far, spread(press, event));
}, options);
document.addEventListener('pointercancel', function () { press = null; }, options);
document.addEventListener('pointerup', function (event) {
	var down = press;
	press = null;
	if (!down || event.pointerId !== down.id || event.timeStamp - down.at > 500 || Math.max(down.far, spread(down, event)) > 10) return;
	var key = event.clientX < innerWidth / 4 ? 'ArrowLeft' : event.clientX >= innerWidth * 3 / 4 ? 'ArrowRight' : undefined;
	var path = event.composedPath();
	if (!key || !(path[0] instanceof Element) || !getSelection().isCollapsed || getComputedStyle(path[0]).cursor === 'pointer') return;
	if (path.some(function (node) { return node instanceof Element && node.matches(INTERACTIVE); })) return;
	post({ type: 'view-tap', key: key });
}, options);
window.addEventListener('message', function (event) {
	var data = event.data;
	if (event.source !== parent || !data) return;
	if (data.type === 'view-grid') {
		grid = data.rows;
		measure();
	}
	if (data.type === 'view-shown') showVideos(data.shown === true);
	if (data.type !== 'view-position' || !(data.top >= 0)) return;
	var scroller = mainScroller();
	if (!scroller) return;
	scroller.scrollTo({ top: data.top, behavior: 'instant' });
	last.set(scroller, scroller.scrollTop);
});
document.addEventListener('scroll', function (event) {
	var scroller = event.target === document ? root : event.target;
	if (scroller !== mainScroller()) return;
	var max = scroller.scrollHeight - scroller.clientHeight;
	var y = Math.min(Math.max(scroller.scrollTop, 0), max);
	if (y === last.get(scroller)) return;
	last.set(scroller, y);
	post({ type: 'view-position', top: y });
}, options);
addEventListener('resize', soon);
addEventListener('load', soon, true);
document.addEventListener('loadedmetadata', soon, true);
document.addEventListener('toggle', soon, true);
new ResizeObserver(soon).observe(document.documentElement);
})();`;

export const PAGE_BRIDGE_HASH = 'sha256-zVFKPVpGAiMRUKGPGwfZD8PJU7q0XXepl0udToXAXYo=';

export const PAGE_LINKS = `(function () {
'use strict';
${ENLARGE_PICTURES}
function post(message) { parent.postMessage(message, '*'); }
function address(node) {
	if (!(node instanceof Element) || !node.matches('a, area')) return null;
	var href = node.getAttribute('href');
	return href === null ? node.getAttributeNS('http://www.w3.org/1999/xlink', 'href') : href;
}
function scheme(href) {
	try { return new URL(href).protocol; } catch (error) { return ''; }
}
function full(href) {
	var base = document.querySelector('base[href]');
	if (!href || !base || !/^https?:$/.test(scheme(base.getAttribute('href')))) return href;
	try { return new URL(href, base.href).href; } catch (error) { return href; }
}
function saves(link) { return link.hasAttribute('download') && /^(data|blob):$/.test(scheme(address(link))); }
function run(href) {
	var code = new URL(href).href.slice('javascript:'.length);
	try { code = decodeURIComponent(code); } catch (error) {}
	(0, eval)(code);
}
function detour(node, name) {
	var target = node.getAttribute(name);
	node.setAttribute(name, '_blank');
	return function () {
		if (node.getAttribute(name) !== '_blank') return;
		if (target === null) node.removeAttribute(name);
		else node.setAttribute(name, target);
	};
}
function linkOf(event) { return event.composedPath().find(function (node) { return address(node) !== null; }); }
function shares(link) { return saves(link) && navigator.maxTouchPoints > 0 && typeof navigator.share === 'function'; }
function share(link) {
	var name = link.getAttribute('download') || 'file';
	new Promise(function (resolve, reject) {
		var file = new XMLHttpRequest();
		file.open('GET', address(link));
		file.responseType = 'arraybuffer';
		file.onload = function () { resolve(new File([file.response], name, { type: file.getResponseHeader('content-type') || '' })); };
		file.onerror = reject;
		file.send();
	}).then(function (file) { return navigator.share({ files: [file] }); }).catch(function (error) { if (error.name !== 'AbortError') post({ type: 'view-unsaved', name: name }); });
}
function offer(event) {
	var link = linkOf(event);
	if (!link || event.defaultPrevented || !shares(link)) return;
	event.preventDefault();
	share(link);
}
addEventListener('click', offer);
var click = HTMLElement.prototype.click;
HTMLAnchorElement.prototype.click = function () {
	if (!this.isConnected) this.addEventListener('click', offer, { once: true });
	click.call(this);
};
addEventListener('click', function (event) {
	var link = linkOf(event);
	if (!link || saves(link)) return;
	var restore = detour(link, 'target');
	setTimeout(function () {
		restore();
		var href = address(link);
		if (event.defaultPrevented || href === null || saves(link)) return;
		href = href.trim();
		if (scheme(href) === 'javascript:') return run(href);
		if (href && href.charAt(0) !== '#') return post({ type: 'view-link', href: full(href) });
		var name = href.slice(1);
		try { name = decodeURIComponent(name); } catch (error) {}
		var part = document.getElementById(name);
		if (part) part.scrollIntoView();
		else if (!name || name === 'top') scrollTo(0, 0);
	});
}, true);
function setting(form, submitter, name) {
	var own = submitter && submitter.getAttribute('form' + name);
	return (own === null || own === undefined ? form.getAttribute(name) : own) || '';
}
function dialog(form, submitter) { return setting(form, submitter, 'method').toLowerCase() === 'dialog'; }
function send(form, submitter) {
	var action = full(setting(form, submitter, 'action'));
	if (scheme(action) === 'javascript:') return run(action);
	if (!/^https?:$/.test(scheme(action)) || setting(form, submitter, 'method').toLowerCase() === 'post') return post({ type: 'view-form' });
	var url = new URL(action);
	url.search = new URLSearchParams(Array.from(new FormData(form, submitter), function (pair) {
		return [pair[0], typeof pair[1] === 'string' ? pair[1] : pair[1].name];
	}));
	post({ type: 'view-link', href: url.href });
}
addEventListener('submit', function (event) {
	var form = event.target;
	var submitter = event.submitter || null;
	if (dialog(form, submitter)) return;
	var restore = submitter && submitter.hasAttribute('formtarget') ? detour(submitter, 'formtarget') : detour(form, 'target');
	setTimeout(function () {
		restore();
		if (!event.defaultPrevented) send(form, submitter);
	});
}, true);
var submit = HTMLFormElement.prototype.submit;
HTMLFormElement.prototype.submit = function () {
	if (dialog(this, null)) submit.call(this);
	else if (this.isConnected) send(this, null);
};
window.open = function (url) {
	post({ type: 'view-link', href: full(String(url || 'about:blank')) });
	return null;
};
addEventListener('message', function (event) {
	if (event.source !== parent || !event.data || event.data.type !== 'view-theme') return;
	var style = document.querySelector('style[data-view-theme]');
	if (style) style.textContent = event.data.css;
});
addEventListener('keydown', function (event) { if (event.key === 'Escape') post({ type: 'view-escape' }); });
addEventListener('error', function (event) { if (event.target.src) post({ type: 'view-media', src: event.target.src }); }, true);
addEventListener('message', function (event) {
	if (event.source !== parent || !event.data || event.data.type !== 'view-media') return;
	['src', 'poster'].forEach(function (name) {
		document.querySelectorAll('[' + name + ']').forEach(function (node) {
			if (node[name] !== event.data.from) return;
			node.removeAttribute(name);
			node[name] = event.data.to;
			var player = node.closest('video, audio');
			if (player && name === 'src') player.load();
		});
	});
});
var focused = null;
addEventListener('message', function (event) {
	if (event.source !== parent || !event.data) return;
	if (event.data.type === 'view-focus' && focused) focused.focus({ preventScroll: true });
	if (event.data.type !== 'view-enlarge') return;
	enlargePictures(document.documentElement, event.data.label, function (picture) {
		focused = document.activeElement;
		if (focused && focused.shadowRoot) focused = focused.shadowRoot.activeElement;
		focus();
		post(Object.assign({ type: 'view-picture' }, picture));
	});
});
var frame = location.search;
addEventListener('pagehide', function () { post({ type: 'view-leave', frame: frame }); });
})();`;

export const PAGE_LINKS_HASH = 'sha256-FTzmUnMSH0MnYnEg5CQD2jQrlgO2ZrIlTkcf48Bh3qo=';

export const PAGE_STORAGE = `(function () {
'use strict';
function memory() {
	function put(items, key, value) {
		return Reflect.defineProperty(items, key, { value: String(value), configurable: true, enumerable: true, writable: true });
	}
	var items = Object.create({
		get length() { return Object.keys(items).length; },
		key: function (index) { return Object.keys(items)[index] || null; },
		getItem: function (key) { return Object.prototype.hasOwnProperty.call(items, key) ? items[key] : null; },
		setItem: function (key, value) { put(items, key, value); },
		removeItem: function (key) { delete items[key]; },
		clear: function () { Object.keys(items).forEach(function (key) { delete items[key]; }); }
	});
	return new Proxy(items, { set: put });
}
['localStorage', 'sessionStorage'].forEach(function (name) {
	Object.defineProperty(window, name, { configurable: true, value: memory() });
});
})();`;
