// Amounts are stroops, seven decimals.
const ONE = 10_000_000n;

/** The exact amount, all seven decimals. */
export function exact(v: bigint): string {
  const sign = v < 0n ? '-' : '';
  const n = v < 0n ? -v : v;
  return `${sign}${n / ONE}.${String(n % ONE).padStart(7, '0')}`;
}

/** Two decimals, rounded down, so a payout is never shown higher than it is. */
export function short(v: bigint): string {
  const cents = v / (ONE / 100n);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

/** For heights and positions only. */
export const toNumber = (v: bigint) => Number(v) / 1e7;

/** An eight decimal price. */
export function price(v: bigint): string {
  return `${v / 100_000_000n}.${String(v % 100_000_000n).padStart(8, '0')}`;
}
