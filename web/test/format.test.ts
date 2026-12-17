import { expect, it } from 'vitest';
import { exact, price, short } from '../src/format.ts';

it('formats stroops without rounding up', () => {
  expect(exact(114770891n)).toBe('11.4770891');
  expect(short(114770891n)).toBe('11.47');
  expect(short(300000000n)).toBe('30.00');
  expect(short(0n)).toBe('0.00');
  expect(exact(-5n)).toBe('-0.0000005');
  expect(price(115697235n)).toBe('1.15697235');
});
