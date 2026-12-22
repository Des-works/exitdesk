# ExitDesk

**Sell tokenized fund shares for USDC in one Stellar transaction.** A Soroban contract with a live testnet sandbox in your browser.

**[Try it live](https://exitdesk.vercel.app)**

![The ExitDesk start page: Sell fund shares. Get dollars.](docs/img/hero.png)

![The flow on testnet: launch a desk, watch the setup steps light up, lend, sell, then see a sale refused because the pool was pushed](docs/img/flow.gif)

<sub>Recorded from the production build against real testnet. The waits for the network are sped up, so it does not show real time.</sub>

In the browser you can:

* **Launch your own desk** on testnet, then lend 30 TUSD to it and sell 10 DTF into it.
* **Break it** with twelve buttons: an old price, a pushed pool, a clawback, a freeze and more.
* **Play the oracle and the issuer**, and see each refusal by name with the guard that raised it.

## Contents

* [What it does and who it is for](#what-it-does-and-who-it-is-for)
* [Try it in your browser](#try-it-in-your-browser)
* [How a sale flows](#how-a-sale-flows)
* [How pricing and the fee work](#how-pricing-and-the-fee-work)
* [Safety checks](#safety-checks)
* [Break it](#break-it)
* [Real and mocked](#real-and-mocked)
* [Limits](#limits)
* [Deployed on testnet](#deployed-on-testnet)
* [Run the scripts](#run-the-scripts)
* [Test output](#test-output)
* [Rebuild](#rebuild)

## What it does and who it is for

A treasury holds a tokenized fund and needs USDC now. It sells shares to the desk and is paid in the same transaction, at the lower of the oracle price and the pool spot price, less a fee.

Liquidity providers (LPs) supply the USDC. The desk holds the shares it buys. An LP leaves at any time with a pro rata part of both the USDC and the shares.

This proves a mechanism, not a better price. In a one time mainnet read on 17 Dec 2026, selling 10 USDY straight to the Aquarius pool paid about 25 bps more than this desk would have. No command here reproduces that read.

Testnet only. Not audited.

## Try it in your browser

Each visitor gets a private desk on testnet. The page makes throwaway keys in the browser, funds one account from friendbot and deploys the two committed wasm files by hash. Setup usually takes one to two minutes. There is no backend and nothing to install. The test tokens are called DTF (the fund share) and TUSD (the dollar).

1. Lend 30 TUSD.
2. Sell 10 DTF.
3. Break it.

The keys live in this browser tab only. "Start over" under Details throws them away. A reload resumes the same desk. If a transaction's outcome is not known yet, the page says so and offers "Check again" before it lets you send anything new.

| Setup, one real transaction per step | After a sale |
|---|---|
| ![Seven setup steps with their transaction links](docs/img/setup.png) | ![The console after selling 10 DTF, with the receipt and the desk's holdings](docs/img/after-sale.png) |
| **A refusal, with the guard that raised it** | **An issuer clawback** |
| ![A sale refused with PoolDiverged, the pool band guard lit red](docs/img/refusal.png) | ![Before and after figures when the issuer claws shares back from the desk](docs/img/clawback.png) |

<p align="center"><img src="docs/img/phone.png" width="300" alt="The console on a phone"></p>

Launching deploys new contracts, so it depends on testnet having room. When testnet storage is over its target, rent can rise past the largest fee one transaction can carry (about 429 XLM). On 22 Dec 2026 a single deploy was priced at about 1,562 XLM. The page then says so, sends nothing for that step, and shows a recording of a finished run with links to real transactions. Try again works once the price comes down.

The section "Mainnet reference data" on the page reads the RedStone USDY price and the Aquarius reserves from a public mainnet RPC. It is not a bid. No desk is deployed on mainnet.

To run the page yourself, with Node 22.12 or newer:

```
cd web
npm ci
npm run dev
```

The browser desk uses the settings in `config/testnet.json` with three changes:

| Setting | Scripts | Browser desk | Why |
|---|---|---|---|
| `max_age` | 50400 s (14 hours) | 90 s | so that an old price can be shown live |
| `epoch_cap` | 25 USDC | 100 TUSD | so that one visitor can play several sales |
| `max_held` | 20 shares | 50 DTF | so that one visitor can play several sales |

While you are on the page it republishes the stand in oracle's price when it gets old, unless you stop the feed.

## How a sale flows

```mermaid
sequenceDiagram
    autonumber
    actor S as Seller
    participant D as Desk contract
    participant O as Oracle
    participant P as Pool
    participant V as LP vault (the desk's USDC and shares)
    participant I as Fund share contract
    Note over V,I: The issuer can freeze the desk or claw its shares back at any time
    S->>D: exit(seller, shares, min_usdc_out, valid_until)
    D->>D: paused, allowlist, deadline, sale size
    D->>I: is the desk still authorized?
    D->>V: book any clawback as a loss
    D->>O: lastprice
    O-->>D: price and timestamp
    D->>P: get_reserves
    P-->>D: reserves
    D->>D: price age, pool band, price order, price step, quote, limits
    S->>V: shares
    V->>S: USDC, in the same transaction
```

Lenders put USDC into the vault with `deposit` and take their part out with `withdraw`. The desk admin manages the allowlist, pause and the price baseline.

| Call | Who | What happens |
|---|---|---|
| `quote(shares)` | anyone | Shows what `exit` would pay now. Ignores pause, allowlist and caps |
| `exit(seller, shares, min_usdc_out, valid_until)` | allowed seller | Shares go to the desk, USDC goes to the seller |
| `deposit(lp, usdc_in, min_lp_out)` | allowed LP | USDC goes in, the LP is credited at the current value of cash plus shares. LP credit cannot be transferred |
| `withdraw(lp, lp_in, min_usdc_out)` | LP | Pays the pro rata USDC and shares. Reads no price, checks no allowlist and works while paused |
| `set_allowed`, `set_paused`, `rebase` | admin | Manage the allowlist, pause, and accept a new price baseline |

The contract is [`contracts/exit-desk/src/lib.rs`](contracts/exit-desk/src/lib.rs). It has no upgrade function, no sweep and no price setter.

## How pricing and the fee work

<details>
<summary>Formula and caps</summary>

* The **bid** is the lower of the oracle price and the pool spot price.
* **gross** = shares times bid.
* The **fee** is 15 bps plus up to 50 bps more as the desk fills with shares, capped at 100 bps. In full: `fee_bps = min(100, 15 + ceil(50 * min(exposure, assets) / assets))`, where `assets` is the desk's cash plus its shares at the oracle price, and `exposure` is the value at the oracle price of the shares it would hold after the sale.
* **net** = gross less the fee. The fee rounds up and payouts round down. The fee stays in the desk, for the LPs.
* The seller sets `min_usdc_out` and `valid_until`.

Demo limits in `config/testnet.json`: 50 USDC of total assets at deposit, 20 shares held, 10 shares per sale, 25 USDC paid out per 24 hour window, and at least 0.1 per sale or deposit. All of these are constructor arguments. The browser desk raises two of them, see [above](#try-it-in-your-browser).

</details>

## Safety checks

<details>
<summary>Every check and the error it raises</summary>

`exit` and `deposit` refuse when the oracle reading is older than 14 hours (90 seconds in the browser), when the price moved down more than 5 bps or up more than 10 bps (plus 5 bps per day) since the last accepted reading, or when pool spot is more than 150 bps under or 100 bps over the oracle.

| Error | Refused when | Calls |
|---|---|---|
| `Paused` | the admin paused the desk | exit, deposit |
| `NotAllowed` | the account is not on the allowlist | exit, deposit |
| `Expired` | the order's deadline has passed | exit |
| `BadAmount` | an amount is under the minimum, negative, or would pay or credit nothing | exit, deposit, withdraw |
| `ExitTooLarge` | one sale is above the per sale cap | exit |
| `Frozen` | the issuer has withdrawn the desk's authorization | exit, deposit |
| `BadPrice` | the oracle has no price, or one that is zero or less | exit, deposit, quote, rebase |
| `Stale` | the price is older than `max_age`, is dated in the future, or is older than or contradicts the last accepted reading | exit, deposit, quote, rebase |
| `BadPool` | the pool's reserves are missing or zero | exit, deposit, quote, rebase |
| `PoolDiverged` | pool spot is outside the band around the oracle price | exit, deposit, quote, rebase |
| `PriceFell` | the price fell too far since the last accepted reading | exit, deposit, quote |
| `PriceJumped` | the price rose too far since the last accepted reading | exit, deposit, quote |
| `Slippage` | the result is under the minimum the caller set | exit, deposit, withdraw |
| `InsufficientCash` | the desk does not have the USDC | exit, quote |
| `InventoryCap` | the desk would hold too many shares | exit |
| `EpochCap` | too much USDC has been paid out in this 24 hour window | exit |
| `AssetCap` | the deposit would lift total assets above the cap | deposit |
| `PoolWipedOut` | LP credit exists but the desk's assets are worth nothing | deposit |
| `BadConfig` | the constructor got a setup it cannot use | deploy |

A clawback is not refused. The desk books the missing shares as a loss on the next deposit, exit or withdraw.

</details>

## Break it

<details>
<summary>The twelve buttons on the page</summary>

Each one first puts the desk back to a working state, stages one thing, shows what the contract does, and undoes the staging. Refused sales are simulated, so nothing is sent for them. Staging and undoing are real transactions.

| Group | Button | What happens |
|---|---|---|
| Price | Old price | The feed stops until the price is older than 90 seconds: `Stale` |
| Price | Price jumps | The price rises 0.2%: `PriceJumped` |
| Price | Price drops | The price falls 0.1%: `PriceFell` |
| Price | Pool is pushed | The pool is pushed 2% lower: `PoolDiverged` |
| Seller | Stranger sells | An account that is not allowed tries to sell: `NotAllowed` |
| Seller | Late order | The deadline was a minute ago: `Expired` |
| Seller | Minimum payout too high | One stroop above the quote: `Slippage` |
| Seller | Too big a sale | More than 10 DTF at once: `ExitTooLarge` |
| Issuer and admin | Desk paused | `Paused` |
| Issuer and admin | Free money sent in | Tokens sent straight to the desk are not counted |
| Issuer and admin | Issuer claws back | 5 DTF are taken from the desk, with before and after figures |
| Issuer and admin | Issuer freezes | `Frozen`, then the desk is unfrozen and a real sale is sent. If the desk is short of TUSD, it first takes the lender's part out and lends 30 TUSD again |

</details>

## Real and mocked

<details>
<summary>What is real on testnet and what stands in</summary>

Real on testnet: the desk contract, Stellar Asset Contracts, trustlines, issuer authorization, freeze and clawback, and every transaction listed below.

Mocked:

| Part | On testnet | Real mode (constructor arguments, never deployed) |
|---|---|---|
| Fund share | `DTF`, our own asset with authorization required, revocable and clawback | Ondo USDY [`CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP`](https://stellar.expert/explorer/public/contract/CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP) |
| Dollar | `TUSD`, our own asset | Circle USDC [`CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`](https://stellar.expert/explorer/public/contract/CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75) |
| Oracle | `mock-market`, price set by the demo admin (in the browser, by you) | RedStone [`CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`](https://stellar.expert/explorer/public/contract/CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF) |
| Pool | `mock-market`, reserves set by the demo admin (in the browser, by you) | Aquarius [`CAFHLHGZXOVNCGFJ7DOXL7JDNMBCEZKDI3LS5NRQH3GXC7CSIMQZHUSM`](https://stellar.expert/explorer/public/contract/CAFHLHGZXOVNCGFJ7DOXL7JDNMBCEZKDI3LS5NRQH3GXC7CSIMQZHUSM) |

The sellers, LPs and issuers are demo keys. There is no partnership with any issuer and no share redemption with an issuer.

</details>

## Limits

<details>
<summary>What it does not do, and what can go wrong</summary>

* Not audited and not ready for production. No yield or APY is promised.
* One oracle feed, no median. A small wrong value inside the price bands is accepted, and so is a slow walk of small steps that stays within the pool band.
* Pool spot ignores swap fee and price impact. Someone who pushes the pool inside the band can lift the desk's bid up to the oracle price. Pushing it down lowers the bid or blocks exits. `min_usdc_out` protects the seller.
* The price is in USD and the payout is in USDC. The desk assumes 1 USDC equals 1 USD.
* If the shares fall in price, LPs bear the loss. No one is committed to buy the desk's inventory. In the test figures, a 1% fall in pool spot after one 10 share sale marks the LP's holdings about 0.07 USDC below the deposit, before pool fee and price impact.
* A new LP can overpay by up to the pool discount on the share part, because deposits are priced at the oracle value.
* If the issuer freezes the desk, exits and deposits are refused, and any withdraw that includes shares reverts, USDC part included. The same happens if the LP is frozen or has no trustline for the share. A permanent freeze locks that USDC too, unless the issuer claws the balance back.
* If the issuer claws shares back, LPs bear it. The desk books the loss on the next deposit, exit or withdraw. Shares sent to the desk without going through it can hide part of the loss.
* The payout cap uses fixed windows, so up to twice the cap can be paid around a window boundary.
* The total assets cap is checked at deposit only. Price moves can lift the value above it.
* The admin can pause, change the allowlist and accept an odd price with `rebase`, as long as it passes the age and pool checks.
* The allowlist covers deposit and exit. Tokens sent straight to the desk are stuck.
* If the USDC issuer freezes the desk, USDC payouts stop.
* In real mode the RedStone oracle and the Aquarius pool can be upgraded by their owners, so the desk trusts them. Freeze and clawback were tested with our own asset, not with USDY.
* The browser page has no wallet connection. It signs with its own throwaway testnet keys, kept in the tab's session storage.
* The page was tested in Chromium and in Playwright's WebKit, not on a real iPhone, Android phone or Firefox. In Lighthouse its mobile performance score is below 85, mostly because of the animated background and glass.

</details>

## Deployed on testnet

<details>
<summary>Contract ids, wasm hashes and transactions</summary>

From the final `npm run demo` on 17 Dec 2026, run in a clean clone:

| What | Contract id |
|---|---|
| exit-desk | [`CABKFX5SPA364LIH2PW2WKL4OYE4HP5POTQ62WUZ3RE5CVZSOY2R7EJP`](https://stellar.expert/explorer/testnet/contract/CABKFX5SPA364LIH2PW2WKL4OYE4HP5POTQ62WUZ3RE5CVZSOY2R7EJP) |
| mock-market | [`CABF4EJD3GZVFGNBHXTPOBEJWCSYC5KKPOWXHJMRNET5W5OZRKULWDEA`](https://stellar.expert/explorer/testnet/contract/CABF4EJD3GZVFGNBHXTPOBEJWCSYC5KKPOWXHJMRNET5W5OZRKULWDEA) |
| DTF | [`CBTUSXO6DVCATUOW2ANUJ5CQNRGSQVZ6T4FSSKOZWMA7BZ5A327JVO45`](https://stellar.expert/explorer/testnet/contract/CBTUSXO6DVCATUOW2ANUJ5CQNRGSQVZ6T4FSSKOZWMA7BZ5A327JVO45) |
| TUSD | [`CBZJL5W7KC6BC7AY35AYVEXQ4TLI6I4QYUL3KUWP6HTJYYRFTSKAH74K`](https://stellar.expert/explorer/testnet/contract/CBZJL5W7KC6BC7AY35AYVEXQ4TLI6I4QYUL3KUWP6HTJYYRFTSKAH74K) |

Committed wasm, also the hashes on testnet:

| File | sha256 |
|---|---|
| `wasm/exit_desk.wasm` | `f1ef70de12247d75fb5aa4a95b968fb64625ca24492f44d1669b13bcb3b4b129` |
| `wasm/mock_market.wasm` | `e72541c96d656ee0e46e056a80e8b2d56daacb7e6d9ffa4d330c05219f5d3aac` |

| Demo step | Transaction |
|---|---|
| Deploy mock-market | [`f60e59f6f272c05e4dce72234acdf795d3772f988beb09f418609361d98e1b72`](https://stellar.expert/explorer/testnet/tx/f60e59f6f272c05e4dce72234acdf795d3772f988beb09f418609361d98e1b72) |
| Deploy exit-desk | [`9a7a82f421ff2414d147b8f2cb26510a49de0b94e86d81b737e98491b6b43009`](https://stellar.expert/explorer/testnet/tx/9a7a82f421ff2414d147b8f2cb26510a49de0b94e86d81b737e98491b6b43009) |
| Authorize the desk for DTF | [`3d52d0fa0c0f55e21c39d7e6c6a5d8fd620f083682605618916c836fbbb6d9ca`](https://stellar.expert/explorer/testnet/tx/3d52d0fa0c0f55e21c39d7e6c6a5d8fd620f083682605618916c836fbbb6d9ca) |
| LP deposits 30 TUSD | [`ca7ec8ea8f30c599682bb17a7bd3bc3b263fc15d65a919179c3f66474c2011a2`](https://stellar.expert/explorer/testnet/tx/ca7ec8ea8f30c599682bb17a7bd3bc3b263fc15d65a919179c3f66474c2011a2) |
| Seller sells 10 DTF for 11.4770891 TUSD | [`9fcf46fbf0b2726dd476ec5931a6dd009f1a9ddbb8484fdc8f64bb818f7fc924`](https://stellar.expert/explorer/testnet/tx/9fcf46fbf0b2726dd476ec5931a6dd009f1a9ddbb8484fdc8f64bb818f7fc924) |
| LP withdraws 18.5229109 TUSD and 10 DTF | [`df5a3c9a3680e941a83bf445547176517d842f3b7e13da3685a0ccee65963219`](https://stellar.expert/explorer/testnet/tx/df5a3c9a3680e941a83bf445547176517d842f3b7e13da3685a0ccee65963219) |

From the final `npm run attack` the same day, 13 of 13 checks passed on desk [`CA5I6N3AE4JBBJOUPSQ5ZD33N4LXWAGHV66FEIOKAOKTDVE4SH73JYRG`](https://stellar.expert/explorer/testnet/contract/CA5I6N3AE4JBBJOUPSQ5ZD33N4LXWAGHV66FEIOKAOKTDVE4SH73JYRG):

| Attack step | Transaction |
|---|---|
| Donate 1 DTF to the desk | [`f293b7f06a35a03f91c212de6253d5b1e438572764ec4ca91fe5966b5dc7887d`](https://stellar.expert/explorer/testnet/tx/f293b7f06a35a03f91c212de6253d5b1e438572764ec4ca91fe5966b5dc7887d) |
| Issuer freezes the desk | [`fb8a3f6c40c7a6586750883f031f55acfffaf84d6ff71a35ad86ffa099b1bab5`](https://stellar.expert/explorer/testnet/tx/fb8a3f6c40c7a6586750883f031f55acfffaf84d6ff71a35ad86ffa099b1bab5) |
| Issuer unfreezes the desk | [`77b23525847f5525dab0586a08267a23a892243c402aceea4c1353ee47094052`](https://stellar.expert/explorer/testnet/tx/77b23525847f5525dab0586a08267a23a892243c402aceea4c1353ee47094052) |
| The sale refused while frozen now succeeds | [`30614ee5758e5bec331df4226a7c7bbb00d19ba0e24a0699008085d8d1cff3d0`](https://stellar.expert/explorer/testnet/tx/30614ee5758e5bec331df4226a7c7bbb00d19ba0e24a0699008085d8d1cff3d0) |
| Issuer claws 5 DTF from the desk | [`2f073977f2d390c0e5d12194509c6550cc089e898405c5dfa5e03b2027206aca`](https://stellar.expert/explorer/testnet/tx/2f073977f2d390c0e5d12194509c6550cc089e898405c5dfa5e03b2027206aca) |
| LP withdraws what is left | [`4ef065d11b1b693a1586fd511aadc5c325842924bac2f37264f9fc253f9e24f8`](https://stellar.expert/explorer/testnet/tx/4ef065d11b1b693a1586fd511aadc5c325842924bac2f37264f9fc253f9e24f8) |

</details>

<details>
<summary>Storage lifetime and restoring archived entries</summary>

Testnet storage expires if nobody extends it. The run script extends both contracts and their code to about 60 days, and the desk does the same for the entries it writes. An archived entry is restored, not lost:

```
stellar keys generate me
stellar keys fund me --network testnet

# contract instance
stellar contract restore --id CABKFX5SPA364LIH2PW2WKL4OYE4HP5POTQ62WUZ3RE5CVZSOY2R7EJP --source-account me --network testnet
# contract code
stellar contract restore --wasm-hash f1ef70de12247d75fb5aa4a95b968fb64625ca24492f44d1669b13bcb3b4b129 --source-account me --network testnet
# one LP balance entry (the demo LP)
stellar contract restore --id CABKFX5SPA364LIH2PW2WKL4OYE4HP5POTQ62WUZ3RE5CVZSOY2R7EJP --key-xdr AAAAEAAAAAEAAAACAAAADwAAAAJMcAAAAAAAEgAAAAAAAAAAlIODgJ2yKyJpuQl0KyPIr7hXzWhyqBWFu6/QC5ZFNU8= --durability persistent --source-account me --network testnet
```

Testnet itself can be reset. After a reset, `npm run demo` makes a fresh deployment.

</details>

## Run the scripts

<details>
<summary>The command line demo, the attack run and the web tests</summary>

The command line demo needs no page. You need Node 22.12 or newer, Stellar CLI 30.0.1 and an internet connection. Rust is only needed to rebuild. There are no npm packages to install for the command line demo.

```
npm run demo
```

This creates fresh testnet keys, funds them from friendbot, deploys the wasm committed in `wasm/`, then runs deposit, quote, exit and withdraw, and checks each amount to the stroop (0.0000001).

On Windows the script runs the CLI inside WSL, so install Stellar CLI in WSL at `~/.local/bin/stellar`. On other systems `stellar` must be on your PATH.

Each command took about 7 minutes on Windows with WSL. If a network or friendbot call fails, run the command again. Each run starts from new keys.

```
npm run attack
```

This runs 13 checks against a fresh deployment: stale, jumping, falling and diverging prices, a seller who is not allowed, an expired order, slippage, the sale cap, pause, a donation, freeze, unfreeze and clawback. Refusals are read from simulation, so they have no transaction hash.

For the web page, in `web/`:

```
npm ci
npm test
npm run build
npm run e2e          # one visitor, end to end on testnet
npm run e2e:roles    # oracle, issuer and admin buttons, recovery after a reload
npm run smoke        # WebKit and phone layout, reduced motion, no JavaScript
```

The last three need the Playwright browsers (`npx playwright install chromium webkit`) and use real testnet. Each takes several minutes.

</details>

## Test output

<details>
<summary>Contract tests (cargo test)</summary>

`cargo test`, output from 17 Dec 2026 with progress notices removed. The desk tests took about 10 minutes on a Windows drive mounted in WSL.

```
running 39 tests
test test::bid_is_never_above_oracle_or_spot ... ok
test test::amount_limits_are_inclusive ... ok
test test::allowlist_guards_exit_and_deposit_but_not_withdraw ... ok
test test::admin_entries_need_the_admin ... ok
test test::clawback_is_booked_once_and_shared ... ok
test test::deposit_after_clawback_prices_on_reduced_assets ... ok
test test::deposit_is_refused_when_lp_out_does_not_fit ... ok
test test::deposit_then_immediate_withdraw_does_not_profit ... ok
test test::direct_transfers_create_no_credit ... ok
test test::entries_emit_their_events ... ok
test test::entry_checks_refuse_and_change_nothing ... ok
test test::exit_moves_exactly_the_quote ... ok
test test::failing_oracle_or_pool_aborts_the_call ... ok
test test::failing_pool_after_clawback_rolls_back_the_loss ... ok
test test::constructor_rejects_bad_setups ... ok
test test::fixture_loss_case ... ok
test test::epoch_cap_is_inclusive_and_rolls_over ... ok
test test::fixture_second_exit ... ok
test test::fixture_steps_1_to_5 ... ok
test test::frozen_desk ... ok
test test::frozen_lp ... ok
test test::frozen_lp_can_still_take_a_cash_only_withdrawal ... ok
test test::full_withdrawal_leaves_nothing ... ok
test test::huge_supply_deposit_succeeds ... ok
test test::huge_supply_full_withdrawal_pays_all_cash ... ok
test test::huge_supply_full_withdrawal_pays_all_shares ... ok
test test::inventory_cap_is_inclusive ... ok
test test::not_enough_cash ... ok
test test::lp_account_without_asset_trustline ... ok
test test::oracle_and_pool_readings ... ok
test test::order_rejects_old_or_changed_readings ... ok
test test::rebase_accepts_a_reading_outside_the_step_band ... ok
test test::spot_above_i128_is_a_bad_pool ... ok
test test::step_band_is_inclusive_and_rise_grows_per_day ... ok
test test::token_order_in_the_pool_does_not_matter ... ok
test test::wiped_out_pool_refuses_deposits ... ok
test test::withdraw_needs_no_oracle_pool_allowlist_or_unpause ... ok
test test::user_entries_need_that_user ... ok
test test::writes_extend_ttl ... ok

test result: ok. 39 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 592.30s

     Running unittests src/lib.rs (target/debug/deps/mock_market-cca75cb3a2f57bf3)

running 6 tests
test test::oracle_metadata ... ok
test test::setters_fail_for_wrong_signer ... ok
test test::admin_sets_price ... ok
test test::lastprice_is_none_for_other_assets ... ok
test test::setters_fail_without_auth ... ok
test test::tokens_are_sorted_and_reserves_follow ... ok

test result: ok. 6 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 9.92s
```

</details>

<details>
<summary>Web unit tests and browser runs</summary>

18 Dec 2026, on the production build against real testnet.

```
npm test
 Test Files  4 passed (4)
      Tests  15 passed (15)

npm run e2e          (abridged)
PASS setup resumed after a reload
PASS reload mid deposit: one deposit, and its receipt is back
PASS reload resumes: same desk, same receipt
PASS stale: Refused: Stale
PASS jump: Refused: PriceJumped
PASS drop: Refused: PriceFell
PASS pool: Refused: PoolDiverged
PASS stranger: Refused: NotAllowed
PASS late: Refused: Expired
PASS min: Refused: Slippage
PASS big: Refused: ExitTooLarge
PASS paused: Refused: Paused
PASS all twelve items held
PASS reload resumes after the withdrawal
PASSED

npm run e2e:roles    (abridged)
PASS reload mid "Desk paused": the pause is looked up and undone
PASS third sale, after lending again: Sold 10 DTF for 11.4770891 TUSD
PASSED

npm run smoke        (abridged)
PASS reduced motion: nothing is animating
PASS webkit: lend and sell paid 11.4770891
PASSED
```

</details>

## Rebuild

<details>
<summary>Build the wasm yourself</summary>

With Rust and the `wasm32v1-none` target:

```
stellar contract build
```

The output is in `target/wasm32v1-none/release/`. A rebuild with Stellar CLI 30.0.1 and rustc 1.97.1 on 17 Dec 2026 gave the same sha256 as the committed files. The run script deploys the files in `wasm/` and checks them against `wasm/SHA256SUMS`.

</details>
