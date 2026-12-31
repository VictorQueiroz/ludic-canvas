import { expect, it } from 'vitest';
import { checkViewProps } from '../tools/ci/view-props.mjs';

const before = 'export interface ViewProps { label?: string }';
const entry = "---\n'ludic-canvas': minor\n---\n\nDescribe the new scroll option.";

it.each(['initialScrollOffset', 'scrollContent'])('requires a changeset for a new %s property', (name) => {
  const after = `export interface ViewProps { label?: string; ${name}?: number }`;
  for (const notes of [[], [entry.replace('ludic-canvas', 'another-package')], [entry.split('\n\n')[0]]]) {
    expect(() => checkViewProps(before, after, notes)).toThrow(name);
  }
  expect(() => checkViewProps(before, after, [entry])).not.toThrow();
});

it('ignores documentation and properties outside ViewProps', () => {
  checkViewProps(before, `/** Example */ ${before} interface Private { extra: number }`, []);
});
