// What the oracle, the issuer and the desk admin can do on a sandbox. Each call
// is signed by the account that holds that role.
import { MARKET } from '../config.ts';
import type { Desk } from './desk.ts';
import { addr, bool, i128, u128, type Sandbox } from './sandbox.ts';

export const RAISED = (MARKET.price * 1002n) / 1000n; // up 0.2%
export const LOWERED = (MARKET.price * 999n) / 1000n; // down 0.1%
export const PUSHED_USDC = (MARKET.reserve_usdc * 98n) / 100n; // pool 2% lower
export const CLAWBACK = 50_000_000n; // 5 DTF
export const GIFT = 10_000_000n; // 1 of each

export type Action =
  | 'raise' | 'lower' | 'push' | 'restore' | 'feedOff' | 'feedOn'
  | 'freeze' | 'unfreeze' | 'claw' | 'pause' | 'resume';

export function createRoles(sandbox: Sandbox, desk: Desk) {
  const { ids, G, call, store } = sandbox;
  // Every write is a new intent, so it gets its own name.
  const step = (name: string) => `${name}-${Date.now()}`;

  async function setPrice(price: bigint) {
    store.data.done.oraclePrice = String(price);
    delete store.data.done.feedOff;
    store.save();
    await sandbox.setPrice('oracle', price);
  }

  const setPool = (usdc: bigint) =>
    call(step('pool'), 'oracle', ids.market, 'set_reserves', u128(MARKET.reserve_asset), u128(usdc));
  const pause = (flag: boolean) => call(step('pause'), 'admin', ids.desk, 'set_paused', bool(flag));
  const authorize = (flag: boolean) =>
    call(step('authorize'), 'assetIssuer', ids.dtf, 'set_authorized', addr(ids.desk), bool(flag));
  const clawback = () => call(step('claw'), 'assetIssuer', ids.dtf, 'clawback', addr(ids.desk), i128(CLAWBACK));
  /** The admin accepts the current price as the one later moves are measured from. */
  const rebase = () => call(step('rebase'), 'admin', ids.desk, 'rebase');
  /** Tokens sent straight to the desk, not through it. */
  const give = async () => {
    await call(step('gift-dtf'), 'seller', ids.dtf, 'transfer', addr(G('seller')), addr(ids.desk), i128(GIFT));
    await call(step('gift-tusd'), 'usdIssuer', ids.tusd, 'mint', addr(ids.desk), i128(GIFT));
  };

  function stopFeed() {
    store.data.done.feedOff = '1';
    store.save();
  }

  async function startFeed() {
    delete store.data.done.feedOff;
    store.save();
    await desk.freshPrice(0);
  }

  async function run(action: Action): Promise<void> {
    switch (action) {
      case 'raise': return setPrice(RAISED);
      case 'lower': return setPrice(LOWERED);
      case 'push': return void (await setPool(PUSHED_USDC));
      case 'restore': {
        await setPool(MARKET.reserve_usdc);
        return setPrice(MARKET.price);
      }
      case 'feedOff': return stopFeed();
      case 'feedOn': return startFeed();
      case 'freeze': return void (await authorize(false));
      case 'unfreeze': return void (await authorize(true));
      case 'claw': return void (await clawback());
      case 'pause': return void (await pause(true));
      case 'resume': return void (await pause(false));
    }
  }

  /** Undoes anything that is staged, so a test starts from a working desk. */
  async function healthy(): Promise<void> {
    const s = await desk.snapshot();
    const [, usdc] = await desk.reserves();
    if (s.paused) await pause(false);
    if (!s.authorized) await authorize(true);
    if (usdc !== MARKET.reserve_usdc) await setPool(MARKET.reserve_usdc);
    if (!desk.feedOn() || desk.feedPrice() !== MARKET.price || s.price !== MARKET.price || s.priceAge > 55) {
      await setPrice(MARKET.price);
    }
  }

  return { run, healthy, setPrice, setPool, pause, authorize, clawback, give, rebase, stopFeed, startFeed };
}

export type Roles = ReturnType<typeof createRoles>;
