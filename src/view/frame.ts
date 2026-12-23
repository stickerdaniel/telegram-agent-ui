export const PAGE_SANDBOX = 'allow-scripts allow-forms allow-modals allow-downloads allow-pointer-lock';

const TELEGRAM_WEB = 'https://web.telegram.org';

export const FRAME_POLICY = `sandbox ${PAGE_SANDBOX}; default-src https: wss: data: blob: 'unsafe-inline' 'unsafe-eval'; upgrade-insecure-requests; frame-ancestors 'self' ${TELEGRAM_WEB}`;

export const FRAME_PAGE = `<!doctype html>
<meta name="color-scheme" content="light dark">
<script>
addEventListener('message', function (event) {
	if (event.source !== parent || !event.data || event.data.type !== 'view-page') return;
	document.open();
	document.write(event.data.html);
	document.close();
});
parent.postMessage({ type: 'view-ready' }, '*');
</script>
`;
