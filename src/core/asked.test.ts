import { expect, test } from 'bun:test';
import { askedOf } from './asked.ts';
import type { Body } from './types.ts';

const OPTIONS = [{ index: 0, label: 'Keep', tab: 'Notes' }];
const blocks = (text: string): Body => ({ blocks: [{ type: 'paragraph', text }] });
const turned = (text: string): Body => ({ blocks: [{ text, type: 'paragraph' }] });

test('a question has the same mark after a store that turns the order of its keys, and another one after a change', async () => {
	const mark = await askedOf(blocks('Ship it?'), OPTIONS);
	expect(await askedOf(turned('Ship it?'), [{ tab: 'Notes', label: 'Keep', index: 0 }])).toBe(mark);
	expect(await askedOf(turned('Drop it?'), OPTIONS)).not.toBe(mark);
	expect(await askedOf(blocks('Ship it?'), [{ index: 0, label: 'Drop', tab: 'Notes' }])).not.toBe(mark);
});
