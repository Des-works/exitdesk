import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { RECORDED, RECORDED_DESK } from '../src/recorded.ts';

it('shows only transactions that the README lists', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  expect(readme).toContain(`| exit-desk | [\`${RECORDED_DESK}\`]`);
  for (const [name, hash] of RECORDED) expect(readme).toContain(`| ${name} | [\`${hash}\`]`);
});
