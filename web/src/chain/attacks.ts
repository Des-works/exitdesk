// "Break it": each item stages one thing on the visitor's desk, shows what the
// contract does about it, and puts the desk back. Refusals are read from a
// failed simulation of the real `exit`, so nothing is sent for them.
import { DESK_CFG, LEND, MARKET, SELL } from '../config.ts';
import { exact } from '../format.ts';
import type { Desk, Snapshot } from './desk.ts';
import { Refusal, type Reason } from './errors.ts';
import { ledgerTime, sleep } from './net.ts';
import { CLAWBACK, LOWERED, PUSHED_USDC, RAISED, type Roles } from './roles.ts';
import { addr, i128, u64, type Role, type Sandbox } from './sandbox.ts';

export const GROUPS = ['Price', 'Seller', 'Issuer and admin'] as const;

export const ATTACKS = [
  { id: 'stale', group: 'Price', label: 'Old price', expect: 'Stale', blocked: 'The desk refused to pay on a price older than 90 seconds.' },
  { id: 'jump', group: 'Price', label: 'Price jumps', expect: 'PriceJumped', blocked: 'The desk refused a price 0.2% above the last one it accepted.' },
  { id: 'drop', group: 'Price', label: 'Price drops', expect: 'PriceFell', blocked: 'The desk refused a price 0.1% below the last one it accepted.' },
  { id: 'pool', group: 'Price', label: 'Pool is pushed', expect: 'PoolDiverged', blocked: 'The desk refused to pay while the pool was over 1.5% under the oracle.' },
  { id: 'stranger', group: 'Seller', label: 'Stranger sells', expect: 'NotAllowed', blocked: 'The desk refused a seller that is not on its allowlist.' },
  { id: 'late', group: 'Seller', label: 'Late order', expect: 'Expired', blocked: 'The desk refused an order that had run out a minute earlier.' },
  { id: 'min', group: 'Seller', label: 'Minimum payout too high', expect: 'Slippage', blocked: 'The desk refused to sell for less than the minimum the seller set.' },
  { id: 'big', group: 'Seller', label: 'Too big a sale', expect: 'ExitTooLarge', blocked: 'The desk refused a single sale of more than 10 DTF.' },
  { id: 'paused', group: 'Issuer and admin', label: 'Desk paused', expect: 'Paused', blocked: 'The desk refused a sale while its admin had it paused.' },
  { id: 'gift', group: 'Issuer and admin', label: 'Free money sent in', expect: '', blocked: '' },
  { id: 'claw', group: 'Issuer and admin', label: 'Issuer claws back', expect: '', blocked: '' },
  { id: 'freeze', group: 'Issuer and admin', label: 'Issuer freezes', expect: 'Frozen', blocked: 'The desk refused a sale while the issuer had it frozen.' },
] as const;

export type AttackId = (typeof ATTACKS)[number]['id'];

export interface Row {
  label: string;
  before: string;
  after: string;
}

export interface Outcome {
  id: AttackId;
  label: string;
  /** Whether the contract did what this item expects. */
  held: boolean;
  /** Set when the sale was refused. */
  reason?: Reason;
  /** True when the age of the price was measured as too old. */
  oldPrice?: boolean;
  text: string;
  rows?: Row[];
  /** A real sale made after the desk was put back. */
  sale?: { hash: string; net: string };
}

export type Progress = (message: string) => void;

export function createAttacks(sandbox: Sandbox, desk: Desk, roles: Roles) {
  const { ids, G } = sandbox;

  /** Simulates the seller's real call. Returns why it is refused, if it is. */
  async function trial(who: Role = 'seller', o: { shares?: bigint; min?: bigint; validUntil?: number } = {}) {
    const validUntil = o.validUntil ?? (await ledgerTime()) + 600;
    try {
      await desk.simulate(who, ids.desk, 'exit',
        addr(G(who)), i128(o.shares ?? SELL), i128(o.min ?? 0n), u64(BigInt(validUntil)));
      return undefined;
    } catch (e) {
      if (e instanceof Refusal) return e.reason;
      throw e;
    }
  }

  /** Waits until the chain's clock puts the price past `max_age`. */
  async function waitForOldPrice(say: Progress) {
    const limit = Number(DESK_CFG.max_age);
    for (;;) {
      const age = await desk.priceAge();
      if (age > limit) return;
      for (let left = limit + 1 - age, i = 0; i < 3 && left > 0; i++, left--) {
        say(`Price expires in ${left} s`);
        await sleep(1000);
      }
    }
  }

  async function refusal(id: AttackId, say: Progress): Promise<{ reason?: Reason; oldPrice?: boolean; note: string }> {
    switch (id) {
      case 'stale': {
        roles.stopFeed();
        try {
          await waitForOldPrice(say);
          return { reason: await trial(), oldPrice: true, note: 'Price feed back on.' };
        } finally {
          await roles.startFeed();
        }
      }
      case 'jump':
      case 'drop': {
        say('Moving the price');
        // The allowed rise grows by the day, so measure from the price as it is now.
        await roles.rebase();
        await roles.setPrice(id === 'jump' ? RAISED : LOWERED);
        try {
          return { reason: await trial(), note: 'Price restored.' };
        } finally {
          await roles.setPrice(MARKET.price);
        }
      }
      case 'pool': {
        say('Pushing the pool');
        await roles.setPool(PUSHED_USDC);
        try {
          return { reason: await trial(), note: 'Pool restored.' };
        } finally {
          await roles.setPool(MARKET.reserve_usdc);
        }
      }
      case 'paused': {
        say('Pausing the desk');
        await roles.pause(true);
        try {
          return { reason: await trial(), note: 'Desk resumed.' };
        } finally {
          await roles.pause(false);
        }
      }
      // The oracle account is funded and not on the allowlist.
      case 'stranger': return { reason: await trial('oracle'), note: '' };
      case 'late': return { reason: await trial('seller', { validUntil: (await ledgerTime()) - 60 }), note: '' };
      case 'min': {
        const { net } = await desk.quote(SELL);
        return { reason: await trial('seller', { min: net + 1n }), note: '' };
      }
      case 'big': return { reason: await trial('seller', { shares: DESK_CFG.max_exit + 1n }), note: '' };
      default: throw new Error(`not a refusal: ${id}`);
    }
  }

  async function view(): Promise<Snapshot & { net?: bigint; takes: [bigint, bigint] }> {
    const s = await desk.snapshot();
    const { quote } = await desk.tryQuote(SELL);
    return { ...s, net: quote?.net, takes: await desk.wouldWithdraw(s.lpCredit) };
  }

  const amount = (v: bigint | undefined, unit: string) => (v === undefined ? 'none' : `${exact(v)} ${unit}`);
  const takes = ([c, a]: [bigint, bigint]) => `${exact(c)} TUSD + ${exact(a)} DTF`;

  /** Lends again when the desk has too few dollars left to pay for one more sale. */
  async function topUp(say: Progress) {
    const { net } = await desk.quote(SELL);
    const s = await desk.snapshot();
    if (net <= s.cash || s.lpDollars + s.cash < LEND) return;
    say('Lending again so the desk can pay');
    await desk.withdraw();
    if ((await desk.snapshot()).lpDollars >= LEND) await desk.deposit(LEND);
  }

  async function run(id: AttackId, say: Progress = () => {}): Promise<Outcome> {
    const item = ATTACKS.find((a) => a.id === id)!;
    const base = { id, label: item.label };
    say('Checking the desk');
    await roles.healthy();

    if (id === 'gift') {
      const before = await view();
      say('Sending 1 DTF and 1 TUSD to the desk');
      await roles.give();
      const after = await view();
      const untouched = before.cash === after.cash && before.lpCredit === after.lpCredit;
      const same = untouched && before.held === after.held && before.net === after.net;
      // After a clawback the desk has not booked yet, it counts what it holds, so
      // shares sent in raise the count again, up to what it had booked.
      const gap = untouched && after.held > before.held && before.held === before.deskShares;
      return {
        ...base,
        held: (same || gap) && after.deskShares > before.deskShares && after.deskDollars > before.deskDollars,
        text: same ? 'The balances grew. What the desk counts did not.'
          : gap ? 'A clawback was not booked yet, so the share sent in filled part of that gap. The dollars did not count.'
            : 'What the desk counts changed.',
        rows: [
          { label: 'DTF at the desk', before: exact(before.deskShares), after: exact(after.deskShares) },
          { label: 'TUSD at the desk', before: exact(before.deskDollars), after: exact(after.deskDollars) },
          { label: 'DTF the desk counts', before: exact(before.held), after: exact(after.held) },
          { label: 'TUSD the desk counts', before: exact(before.cash), after: exact(after.cash) },
          { label: 'Lender credit', before: exact(before.lpCredit), after: exact(after.lpCredit) },
          { label: 'Estimated payout for 10 DTF', before: amount(before.net, 'TUSD'), after: amount(after.net, 'TUSD') },
        ],
      };
    }

    if (id === 'claw') {
      const before = await view();
      say('The issuer takes 5 DTF back');
      await roles.clawback();
      const after = await view();
      const expected = before.held < after.deskShares ? before.held : after.deskShares;
      const lost = before.held - after.held;
      return {
        ...base,
        held: after.held === expected,
        text: lost >= CLAWBACK ? 'The shares are gone and the lender bears it.'
          : lost > 0n ? 'The shares are gone. Shares sent straight to the desk covered part, and the lender bears the rest.'
            : 'The shares are gone, but shares sent straight to the desk covered them, so the lender lost nothing.',
        rows: [
          { label: 'DTF at the desk', before: exact(before.deskShares), after: exact(after.deskShares) },
          { label: 'DTF the desk counts', before: exact(before.held), after: exact(after.held) },
          { label: 'Lender would get', before: takes(before.takes), after: takes(after.takes) },
        ],
      };
    }

    if (id === 'freeze') {
      await topUp(say);
      say('Freezing the desk');
      await roles.authorize(false);
      let reason: Reason | undefined;
      try {
        reason = await trial();
      } finally {
        await roles.authorize(true);
      }
      // The same sale again, now that the desk is unfrozen.
      let sale: Outcome['sale'];
      let after = 'Unfrozen.';
      const blocked = await trial();
      if (blocked) {
        after = `Unfrozen. A sale would now be refused: ${blocked.name}.`;
      } else {
        say('Unfrozen. Selling again');
        const { net } = await desk.quote(SELL);
        const sold = await desk.sell(SELL, net);
        sale = { hash: sold.hash, net: String(sold.net) };
        after = `Unfrozen, and the same sale paid ${exact(sold.net)} TUSD.`;
      }
      return { ...base, held: reason?.name === item.expect, reason, text: after, sale };
    }

    const { reason, oldPrice, note } = await refusal(id, say);
    const held = reason?.name === item.expect;
    return {
      ...base,
      held,
      reason,
      oldPrice,
      text: [held ? '' : reason ? 'Not the expected refusal.' : 'The sale was not refused.', note]
        .filter(Boolean).join(' '),
    };
  }

  return { run, trial };
}

export type Attacks = ReturnType<typeof createAttacks>;
