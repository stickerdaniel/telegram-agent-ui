import type { Body, Labels } from '../core/types.ts';
import type { SecretSpec } from './form.ts';

export const filled = (label: string, values: Record<string, string>) => label.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? (values[name] ?? whole) : whole));

export function duration(minutes: number, labels: Labels): string {
	const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
	return [...(hours > 0 ? [filled(labels.secretHours, { count: String(hours) })] : []), ...(rest > 0 || hours === 0 ? [filled(labels.secretMinutes, { count: String(rest) })] : [])].join(' ');
}

const body = (title: string, lines: string[]): Body => ({ blocks: [{ type: 'paragraph', text: { type: 'bold', text: title } }, ...lines.map((text) => ({ type: 'paragraph' as const, text }))] });

export const openBody = (spec: SecretSpec, labels: Labels): Body => body(spec.title, [spec.reason, ...(spec.asker !== undefined ? [filled(labels.secretAsker, { asker: spec.asker })] : []), labels.secretOnce]);

export function closedBody(spec: SecretSpec, status: 'received' | 'expired' | 'cancelled', labels: Labels): Body {
	const line = { received: labels.secretReceived, expired: labels.secretUnused, cancelled: labels.secretCancelled }[status];
	return body(spec.title, [filled(line, { time: duration(spec.minutes, labels) })]);
}
