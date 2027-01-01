import { test as every } from 'bun:test';

/** `BROWSER_SHARD=2/4` runs every fourth test from the second on and skips the others; without it every test runs. */
const [part = 1, parts = 1] = (process.env.BROWSER_SHARD ?? '1/1').split('/').map(Number);
if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts)) throw new Error(`BROWSER_SHARD must be like 2/4, and it is ${process.env.BROWSER_SHARD}`);

let seen = 0;
const next = () => (seen++ % parts === part - 1 ? every : every.skip);
type Args = Parameters<typeof every>;

/** `test` of bun for the tests of this shard; each row of an `each` counts as a test. */
export const test = Object.assign((...args: Args) => next()(...args), {
	each: (rows: readonly unknown[]) => (...args: Args) => {
		for (const row of rows) next().each([row])(...(args as Parameters<ReturnType<typeof every.each>>));
	},
	if: (condition: boolean) => (condition ? (...args: Args) => next()(...args) : every.skip),
}) as unknown as typeof every;
