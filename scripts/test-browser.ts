const PARTS = { './src/view/shell.browser.ts': 3, './src/secret/form.browser.ts': 2, './src/worker/inbox.browser.ts': 1 };
const args = process.argv.slice(2);
const jobs = Object.entries(PARTS).flatMap(([file, parts]) => Array.from({ length: parts }, (_, index) => ({ file, shard: `${index + 1}/${parts}` })));
const codes = await Promise.all(
	jobs.map(async ({ file, shard }) => {
		const child = Bun.spawn([process.execPath, 'test', file, ...args], { env: { ...process.env, BROWSER_SHARD: shard }, stdout: 'pipe', stderr: 'pipe' });
		const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
		console.log(`== ${file} ${shard}, exit code ${code}\n${out}${err}`);
		return code;
	}),
);
process.exit(codes.find((code) => code !== 0) ?? 0);
