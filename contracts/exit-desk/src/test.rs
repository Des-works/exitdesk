extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Deployer as _, Events as _, IssuerFlags, Ledger as _, MockAuth,
        MockAuthInvoke,
    },
    vec, xdr, Event as _, TryIntoVal,
};
use std::{panic, rc::Rc, vec::Vec as StdVec};

// Section 5 fixture.
const P: i128 = 115_697_235;
const SPOT: i128 = 115_174_000;
const R_ASSET: u128 = 1_000_000_000_000;
const R_USDC: u128 = 1_151_740_000_000;
const NET: i128 = 114_770_891;
const TS: u64 = 1_797_469_830;
const NOW: u64 = TS + 1_000;
const ONE: i128 = 10_000_000; // one whole token

// ---- oracle and pool test double: tests write its storage directly ----

#[contracttype]
enum F {
    Priced, // the only asset the feed has a price for
    Price,
    Reserves,
    Tokens,
    Decimals,
    Base,
    OracleDown,
    PoolDown,
}

#[contract]
struct Feed;

#[contractimpl]
impl Feed {
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        Self::fail_if(&env, F::OracleDown);
        if env.storage().instance().get(&F::Priced) != Some(asset) {
            return None;
        }
        env.storage().instance().get(&F::Price)
    }
    pub fn base(env: Env) -> Asset {
        env.storage().instance().get(&F::Base).unwrap()
    }
    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&F::Decimals).unwrap()
    }
    pub fn get_tokens(env: Env) -> Vec<Address> {
        env.storage().instance().get(&F::Tokens).unwrap()
    }
    pub fn get_reserves(env: Env) -> Vec<u128> {
        Self::fail_if(&env, F::PoolDown);
        env.storage().instance().get(&F::Reserves).unwrap()
    }
}

impl Feed {
    fn fail_if(env: &Env, flag: F) {
        if env.storage().instance().has(&flag) {
            panic!("feed is down");
        }
    }
}

// ---- setup ----

fn config() -> Config {
    Config {
        base_bps: 15,
        slope_bps: 50,
        max_fee_bps: 100,
        max_assets: 50 * ONE,
        max_held: 20 * ONE,
        max_exit: 10 * ONE,
        epoch_cap: 25 * ONE,
        epoch_secs: 86_400,
        min_amount: ONE / 10,
        max_age: 50_400,
        max_fall_bps: 5,
        max_rise_bps: 10,
        rise_bps_per_day: 5,
        max_below_bps: 150,
        max_above_bps: 100,
    }
}

/// Everything the desk is deployed against, before the desk exists.
struct World {
    env: Env,
    admin: Address,
    usdc: Address,
    asset: Address,
    feed: Address,
}

impl World {
    fn new() -> World {
        let env = Env::default();
        env.ledger().set_timestamp(NOW);
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let usdc = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        sac.issuer().set_flag(IssuerFlags::RequiredFlag);
        sac.issuer().set_flag(IssuerFlags::RevocableFlag);
        sac.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
        let asset = sac.address();
        let feed = env.register(Feed, ());
        let w = World {
            env,
            admin,
            usdc,
            asset,
            feed,
        };
        let tokens = vec![&w.env, w.asset.clone(), w.usdc.clone()];
        w.feed_set(F::Tokens, &tokens);
        w.feed_set(F::Priced, &Asset::Stellar(w.asset.clone()));
        w.feed_set(F::Decimals, &8u32);
        w.feed_set(F::Base, &Asset::Other(symbol_short!("USD")));
        w.set_price(P, TS);
        w.set_reserves(R_ASSET, R_USDC);
        w
    }

    fn feed_set<T: IntoVal<Env, Val>>(&self, key: F, value: &T) {
        self.env.as_contract(&self.feed, || {
            self.env.storage().instance().set(&key, value)
        });
    }

    fn set_price(&self, price: i128, timestamp: u64) {
        self.feed_set(F::Price, &PriceData { price, timestamp });
    }

    fn set_reserves(&self, r_asset: u128, r_usdc: u128) {
        self.feed_set(F::Reserves, &vec![&self.env, r_asset, r_usdc]);
    }

    /// With asset reserve 10^8, spot equals the USDC reserve.
    fn set_spot(&self, spot: i128) {
        self.set_reserves(S as u128, spot as u128);
    }

    fn deploy(&self, cfg: &Config) -> Address {
        self.env.register(
            ExitDesk,
            (
                &self.admin,
                &self.usdc,
                &self.asset,
                &self.feed,
                &self.feed,
                cfg.clone(),
            ),
        )
    }
}

struct T {
    w: World,
    desk: Address,
    seller: Address,
    lp1: Address,
    lp2: Address,
}

#[derive(Debug, PartialEq)]
struct Snapshot {
    cash: i128,
    held: i128,
    lp_supply: i128,
    paused: bool,
    epoch: Epoch,
    last: Last,
    balances: StdVec<(i128, i128, i128)>, // usdc, asset, lp
}

impl T {
    fn new() -> T {
        T::with(config())
    }

    fn with(cfg: Config) -> T {
        let w = World::new();
        let desk = w.deploy(&cfg);
        let t = T {
            seller: Address::generate(&w.env),
            lp1: Address::generate(&w.env),
            lp2: Address::generate(&w.env),
            desk,
            w,
        };
        t.sac().set_authorized(&t.desk, &true);
        for user in [&t.seller, &t.lp1, &t.lp2] {
            t.sac().set_authorized(user, &true);
            t.client().set_allowed(user, &true);
        }
        t.sac().mint(&t.seller, &(100 * ONE));
        t.usdc_admin().mint(&t.lp1, &(100 * ONE));
        t.usdc_admin().mint(&t.lp2, &(100 * ONE));
        t
    }

    fn client(&self) -> ExitDeskClient<'_> {
        ExitDeskClient::new(&self.w.env, &self.desk)
    }
    fn sac(&self) -> StellarAssetClient<'_> {
        StellarAssetClient::new(&self.w.env, &self.w.asset)
    }
    fn usdc_admin(&self) -> StellarAssetClient<'_> {
        StellarAssetClient::new(&self.w.env, &self.w.usdc)
    }
    fn usdc(&self, of: &Address) -> i128 {
        TokenClient::new(&self.w.env, &self.w.usdc).balance(of)
    }
    fn asset(&self, of: &Address) -> i128 {
        TokenClient::new(&self.w.env, &self.w.asset).balance(of)
    }

    fn stored<V: TryFromVal<Env, Val>>(&self, key: Key) -> V {
        self.w
            .env
            .as_contract(&self.desk, || get(&self.w.env, &key))
    }

    fn snapshot(&self) -> Snapshot {
        Snapshot {
            cash: self.stored(Key::Cash),
            held: self.stored(Key::Held),
            lp_supply: self.stored(Key::LpSupply),
            paused: self.stored(Key::Paused),
            epoch: self.stored(Key::Epoch),
            last: self.stored(Key::Last),
            balances: [&self.desk, &self.seller, &self.lp1, &self.lp2]
                .iter()
                .map(|a| (self.usdc(a), self.asset(a), self.client().lp_balance(a)))
                .collect(),
        }
    }

    /// Invariants 1 to 3. Call after a successful exit, deposit or withdraw.
    fn check(&self) {
        let s = self.snapshot();
        assert!(s.cash <= self.usdc(&self.desk), "cash above USDC balance");
        assert!(s.held <= self.asset(&self.desk), "held above asset balance");
        let c = self.client();
        assert_eq!(
            c.lp_balance(&self.lp1) + c.lp_balance(&self.lp2),
            s.lp_supply
        );
        if s.lp_supply == 0 {
            assert_eq!((s.cash, s.held), (0, 0));
        }
    }

    fn deposit(&self, lp: &Address, amount: i128) -> i128 {
        let out = self.client().deposit(lp, &amount, &0);
        self.check();
        out
    }

    fn exit(&self, shares: i128) -> i128 {
        let net = self.client().exit(&self.seller, &shares, &0, &u64::MAX);
        self.check();
        net
    }

    fn withdraw(&self, lp: &Address, amount: i128) -> (i128, i128) {
        let out = self.client().withdraw(lp, &amount, &0);
        self.check();
        out
    }

    /// Step 1 and 2 of the fixture: LP1 deposits 30, seller exits 10.
    fn opened() -> T {
        let t = T::new();
        t.deposit(&t.lp1, 300_000_000);
        t.exit(100_000_000);
        t
    }

    fn try_exit(&self, shares: i128) -> Result<i128, Error> {
        flat(self.client().try_exit(&self.seller, &shares, &0, &u64::MAX))
    }

    fn try_deposit(&self, amount: i128) -> Result<i128, Error> {
        flat(self.client().try_deposit(&self.lp1, &amount, &0))
    }

    fn quote_err(&self) -> Option<Error> {
        flat(self.client().try_quote(&ONE)).err()
    }

    /// Invariant 7: the call is refused with `want` and nothing changes.
    fn refused<V: core::fmt::Debug>(&self, want: Error, call: impl FnOnce() -> Result<V, Error>) {
        let before = self.snapshot();
        assert_eq!(call().err(), Some(want));
        assert_eq!(self.snapshot(), before);
    }

    /// The call fails in a token or an external contract, and nothing changes.
    fn fails(&self, call: impl FnOnce() -> bool) {
        let before = self.snapshot();
        assert!(call(), "call succeeded");
        assert_eq!(self.snapshot(), before);
    }

    /// One real auth entry for the next call, signed by `signer`.
    fn sign(&self, signer: &Address, fn_name: &str, args: Vec<Val>, subs: &[MockAuthInvoke]) {
        self.w.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &self.desk,
                fn_name,
                args,
                sub_invokes: subs,
            },
        }]);
    }

    fn desk_events(&self) -> soroban_sdk::testutils::ContractEvents {
        self.w.env.events().all().filter_by_contract(&self.desk)
    }
}

fn flat<V, C: core::fmt::Debug, I: core::fmt::Debug>(
    r: Result<Result<V, C>, Result<Error, I>>,
) -> Result<V, Error> {
    match r {
        Ok(v) => Ok(v.unwrap()),
        Err(e) => Err(e.unwrap()),
    }
}

/// Value of a withdrawal basket with the asset at `price`.
fn mark((c, a): (i128, i128), price: i128) -> i128 {
    c + a * price / S
}

// ---- section 5, to the stroop ----

#[test]
fn fixture_steps_1_to_5() {
    let t = T::new();
    let c = t.client();
    let stats = |cash, held, lp_supply| Stats {
        cash,
        held,
        lp_supply,
        paused: false,
    };
    let nav_assets = || c.stats().cash + c.stats().held * P / S;

    // 1
    assert_eq!(t.deposit(&t.lp1, 300_000_000), 300_000_000);
    assert_eq!(c.stats(), stats(300_000_000, 0, 300_000_000));
    assert_eq!(nav_assets(), 300_000_000);

    // 2
    assert_eq!(
        c.quote(&100_000_000),
        Quote {
            nav: P,
            spot: SPOT,
            bid: SPOT,
            gross: 115_174_000,
            fee_bps: 35,
            fee: 403_109,
            net: NET,
        }
    );
    assert_eq!(t.exit(100_000_000), NET);
    assert_eq!(c.stats(), stats(185_229_109, 100_000_000, 300_000_000));
    assert_eq!(nav_assets(), 300_926_344);

    // 3
    assert_eq!(t.deposit(&t.lp2, 100_000_000), 99_692_169);
    assert_eq!(c.stats(), stats(285_229_109, 100_000_000, 399_692_169));
    assert_eq!(nav_assets(), 400_926_344);

    // 4
    let b1 = t.withdraw(&t.lp1, 300_000_000);
    assert_eq!(b1, (214_086_587, 75_057_762));
    assert_eq!(c.stats(), stats(71_142_522, 24_942_238, 99_692_169));
    assert_eq!(mark(b1, P), 300_926_342);
    assert_eq!(mark(b1, SPOT), 300_533_613);

    // 5
    let b2 = t.withdraw(&t.lp2, 99_692_169);
    assert_eq!(b2, (71_142_522, 24_942_238));
    assert_eq!(c.stats(), stats(0, 0, 0));
    assert_eq!(nav_assets(), 0);
    assert_eq!(mark(b2, P), 100_000_001);
    assert_eq!(mark(b2, SPOT), 99_869_495);
    assert_eq!((t.usdc(&t.desk), t.asset(&t.desk)), (0, 0));
}

// Invariant 4.
#[test]
fn deposit_then_immediate_withdraw_does_not_profit() {
    let t = T::opened();
    let lp_out = t.deposit(&t.lp2, 100_000_000);
    let basket = t.withdraw(&t.lp2, lp_out);
    assert_eq!(basket, (71_142_521, 24_942_237));
    assert_eq!(mark(basket, P), 99_999_999);
}

#[test]
fn fixture_second_exit() {
    let t = T::opened();
    let q = t.client().quote(&100_000_000);
    assert_eq!((q.fee_bps, q.fee, q.net), (54, 621_940, 114_552_060));
    assert_eq!(t.exit(100_000_000), 114_552_060);
    assert_eq!(t.client().stats().held, config().max_held);
    assert_eq!(t.snapshot().epoch.used, 229_322_951);
}

#[test]
fn fixture_loss_case() {
    let t = T::opened();
    t.w.set_spot(114_022_260);
    let basket = t.withdraw(&t.lp1, 300_000_000);
    assert_eq!(mark(basket, 114_022_260), 299_251_369);
    assert_eq!(300_000_000 - mark(basket, 114_022_260), 748_631);
}

// ---- invariants 5 and 6 ----

#[test]
fn bid_is_never_above_oracle_or_spot() {
    let t = T::opened();
    for spot in [113_961_777, SPOT, P, P + 1, 116_854_207] {
        t.w.set_spot(spot);
        let q = t.client().quote(&ONE);
        assert_eq!((q.nav, q.spot), (P, spot));
        assert_eq!(q.bid, P.min(spot));
    }
}

#[test]
fn exit_moves_exactly_the_quote() {
    let t = T::opened();
    let shares = 33_333_333;
    let q = t.client().quote(&shares);
    let before = t.snapshot();
    assert_eq!(t.exit(shares), q.net);
    assert_eq!(t.usdc(&t.seller), before.balances[1].0 + q.net);
    assert_eq!(t.asset(&t.seller), before.balances[1].1 - shares);
    assert_eq!(t.usdc(&t.desk), before.balances[0].0 - q.net);
    assert_eq!(t.asset(&t.desk), before.balances[0].1 + shares);
}

// ---- invariant 8: caps and allowlist ----

#[test]
fn amount_limits_are_inclusive() {
    let t = T::new();
    let max = config().max_assets;
    let min = config().min_amount;
    t.refused(Error::BadAmount, || t.try_deposit(min - 1));
    t.refused(Error::AssetCap, || t.try_deposit(max + 1));
    t.deposit(&t.lp1, min);
    t.refused(Error::AssetCap, || t.try_deposit(max - min + 1));
    t.deposit(&t.lp1, max - min);

    t.refused(Error::BadAmount, || t.try_exit(min - 1));
    t.refused(Error::ExitTooLarge, || t.try_exit(config().max_exit + 1));
    t.exit(min);
    t.exit(config().max_exit);
}

#[test]
fn inventory_cap_is_inclusive() {
    let t = T::new();
    t.deposit(&t.lp1, 500_000_000);
    t.exit(100_000_000);
    t.exit(50_000_000);
    t.refused(Error::InventoryCap, || t.try_exit(50_000_001));
    t.exit(50_000_000);
    assert_eq!(t.client().stats().held, config().max_held);
}

#[test]
fn epoch_cap_is_inclusive_and_rolls_over() {
    let used = 229_322_951; // the two fixture exits
    let mut cfg = config();
    cfg.max_held = 100 * ONE;

    cfg.epoch_cap = used - 1;
    let t = T::with(cfg.clone());
    t.deposit(&t.lp1, 500_000_000);
    // Different cash from the fixture, so read the two nets from the quotes.
    t.exit(100_000_000);
    let spent = t.snapshot().epoch.used;
    let next = t.client().quote(&100_000_000).net;

    for (cap, ok) in [(spent + next, true), (spent + next - 1, false)] {
        cfg.epoch_cap = cap;
        let t = T::with(cfg.clone());
        t.deposit(&t.lp1, 500_000_000);
        t.exit(100_000_000);
        if ok {
            t.exit(100_000_000);
            assert_eq!(t.snapshot().epoch.used, cap);
            continue;
        }
        t.refused(Error::EpochCap, || t.try_exit(100_000_000));

        // The last second of the window is still capped, the next one is not.
        let boundary = (NOW / 86_400 + 1) * 86_400;
        t.w.env.ledger().set_timestamp(boundary - 1);
        t.w.set_price(P, boundary - 1);
        t.refused(Error::EpochCap, || t.try_exit(100_000_000));
        t.w.env.ledger().set_timestamp(boundary);
        let net = t.exit(100_000_000);
        assert_eq!(
            t.snapshot().epoch,
            Epoch {
                id: boundary / 86_400,
                used: net
            }
        );
    }
}

#[test]
fn allowlist_guards_exit_and_deposit_but_not_withdraw() {
    let t = T::opened();
    t.client().set_allowed(&t.seller, &false);
    t.client().set_allowed(&t.lp1, &false);
    t.refused(Error::NotAllowed, || t.try_exit(ONE));
    t.refused(Error::NotAllowed, || t.try_deposit(ONE));
    let stranger = Address::generate(&t.w.env);
    t.refused(Error::NotAllowed, || {
        flat(t.client().try_deposit(&stranger, &ONE, &0))
    });
    t.withdraw(&t.lp1, 300_000_000);
}

// ---- other refusals (invariant 7) ----

#[test]
fn entry_checks_refuse_and_change_nothing() {
    let t = T::opened();
    let c = t.client();

    c.set_paused(&true);
    assert!(c.stats().paused);
    t.refused(Error::Paused, || t.try_exit(ONE));
    t.refused(Error::Paused, || t.try_deposit(ONE));
    c.quote(&ONE); // quote ignores pause
    c.set_paused(&false);

    t.refused(Error::Expired, || {
        flat(c.try_exit(&t.seller, &ONE, &0, &(NOW - 1)))
    });
    t.refused(Error::BadAmount, || {
        flat(c.try_exit(&t.seller, &ONE, &-1, &NOW))
    });
    t.refused(Error::BadAmount, || flat(c.try_deposit(&t.lp1, &ONE, &-1)));
    t.refused(Error::BadAmount, || flat(c.try_withdraw(&t.lp1, &0, &0)));
    t.refused(Error::BadAmount, || flat(c.try_withdraw(&t.lp1, &-1, &0)));
    t.refused(Error::BadAmount, || {
        flat(c.try_withdraw(&t.lp1, &300_000_001, &0))
    });
    t.refused(Error::BadAmount, || flat(c.try_withdraw(&t.lp1, &1, &-1)));
    t.refused(Error::BadAmount, || flat(c.try_quote(&0)));

    let net = c.quote(&ONE).net;
    t.refused(Error::Slippage, || {
        flat(c.try_exit(&t.seller, &ONE, &(net + 1), &NOW))
    });
    let lp_out = ONE * 300_000_000 / 300_926_344;
    t.refused(Error::Slippage, || {
        flat(c.try_deposit(&t.lp1, &ONE, &(lp_out + 1)))
    });
    t.refused(Error::Slippage, || {
        flat(c.try_withdraw(&t.lp1, &300_000_000, &185_229_110))
    });

    // One LP unit rounds down to no USDC and no asset.
    t.refused(Error::BadAmount, || flat(c.try_withdraw(&t.lp1, &1, &0)));

    // Limits that are met exactly pass.
    assert_eq!(c.exit(&t.seller, &ONE, &net, &NOW), net);
    let s = c.stats();
    let lp_out = ONE * s.lp_supply / (s.cash + s.held * P / S);
    assert_eq!(c.deposit(&t.lp1, &ONE, &lp_out), lp_out);
    let s = c.stats();
    let c_out = s.cash * 300_000_000 / s.lp_supply;
    c.withdraw(&t.lp1, &300_000_000, &c_out);
    t.check();
}

#[test]
fn not_enough_cash() {
    let t = T::new();
    assert_eq!(t.quote_err(), Some(Error::InsufficientCash)); // no assets at all
    t.deposit(&t.lp1, ONE);
    t.refused(Error::InsufficientCash, || t.try_exit(10 * ONE));
}

#[test]
fn wiped_out_pool_refuses_deposits() {
    let t = T::new();
    t.deposit(&t.lp1, ONE);
    // Set directly: shares outstanding and nothing behind them.
    t.w.env.as_contract(&t.desk, || {
        set(&t.w.env, &Key::Cash, &0i128);
    });
    t.refused(Error::PoolWipedOut, || t.try_deposit(ONE));
}

#[test]
fn oracle_and_pool_readings() {
    let t = T::opened();
    let c = t.client();

    t.w.env.ledger().set_timestamp(TS + 50_400);
    c.quote(&ONE);
    t.w.env.ledger().set_timestamp(TS + 50_401);
    assert_eq!(t.quote_err(), Some(Error::Stale));
    t.w.env.ledger().set_timestamp(NOW);
    t.w.set_price(P, NOW + 1); // from the future
    assert_eq!(t.quote_err(), Some(Error::Stale));
    t.w.set_price(0, TS);
    assert_eq!(t.quote_err(), Some(Error::BadPrice));
    t.w.env
        .as_contract(&t.w.feed, || t.w.env.storage().instance().remove(&F::Price));
    assert_eq!(t.quote_err(), Some(Error::BadPrice));
    t.w.set_price(P, TS);

    for (r_asset, r_usdc) in [(0, R_USDC), (R_ASSET, 0), (R_ASSET, 1)] {
        t.w.set_reserves(r_asset, r_usdc);
        assert_eq!(t.quote_err(), Some(Error::BadPool));
    }
    t.w.feed_set(F::Reserves, &vec![&t.w.env, R_ASSET]);
    assert_eq!(t.quote_err(), Some(Error::BadPool));

    for (spot, want) in [
        (113_961_776, Some(Error::PoolDiverged)),
        (113_961_777, None),
        (116_854_207, None),
        (116_854_208, Some(Error::PoolDiverged)),
    ] {
        t.w.set_spot(spot);
        assert_eq!(t.quote_err(), want, "spot {spot}");
    }
    t.refused(Error::PoolDiverged, || t.try_exit(ONE));
    t.refused(Error::PoolDiverged, || t.try_deposit(ONE));
}

#[test]
fn order_rejects_old_or_changed_readings() {
    let t = T::opened();
    for (price, ts) in [(P, TS - 1), (P + 1, TS)] {
        t.w.set_price(price, ts);
        assert_eq!(t.quote_err(), Some(Error::Stale));
        t.refused(Error::Stale, || t.try_exit(ONE));
        t.refused(Error::Stale, || t.try_deposit(ONE));
        t.refused(Error::Stale, || flat(t.client().try_rebase()));
    }
}

#[test]
fn step_band_is_inclusive_and_rise_grows_per_day() {
    let t = T::opened();
    // The pool follows the price, so only the step band can refuse.
    let quote_at = |price: i128, ts: u64| {
        t.w.env.ledger().set_timestamp(ts.max(NOW));
        t.w.set_price(price, ts);
        t.w.set_spot(price);
        t.quote_err()
    };
    let later = TS + 100;
    assert_eq!(quote_at(115_639_387, later), None);
    assert_eq!(quote_at(115_639_386, later), Some(Error::PriceFell));
    assert_eq!(quote_at(115_812_932, later), None);
    assert_eq!(quote_at(115_812_933, later), Some(Error::PriceJumped));
    // One whole day after the last reading, the rise limit is 15 bps.
    assert_eq!(quote_at(115_812_933, TS + 86_399), Some(Error::PriceJumped));
    assert_eq!(quote_at(115_870_780, TS + 86_400), None);
    assert_eq!(quote_at(115_870_781, TS + 86_400), Some(Error::PriceJumped));
    // The fall limit does not grow.
    assert_eq!(quote_at(115_639_386, TS + 86_400), Some(Error::PriceFell));
}

#[test]
fn rebase_accepts_a_reading_outside_the_step_band() {
    let t = T::opened();
    let p = P + P / 100;
    t.w.set_price(p, TS + 1);
    t.w.set_spot(p);
    t.refused(Error::PriceJumped, || t.try_exit(ONE));
    t.client().rebase();
    assert_eq!(
        t.desk_events(),
        [Rebased { p, ts: TS + 1 }.to_xdr(&t.w.env, &t.desk)]
    );
    assert_eq!(
        t.snapshot().last,
        Last {
            price: p,
            ts: TS + 1
        }
    );
    t.exit(ONE);
}

// ---- invariants 9, 10, 11 ----

#[test]
fn direct_transfers_create_no_credit() {
    let t = T::opened();
    let before = t.client().stats();
    let quote = t.client().quote(&ONE);
    t.sac().mint(&t.desk, &(7 * ONE));
    t.usdc_admin().mint(&t.desk, &(9 * ONE));

    assert_eq!(t.client().stats(), before);
    assert_eq!(t.client().quote(&ONE), quote);
    assert_eq!(t.client().lp_balance(&t.desk), 0);
    assert_eq!(t.deposit(&t.lp2, 100_000_000), 99_692_169);
    assert_eq!(t.withdraw(&t.lp1, 300_000_000), (214_086_587, 75_057_762));
}

#[test]
fn withdraw_needs_no_oracle_pool_allowlist_or_unpause() {
    let t = T::opened();
    t.w.feed_set(F::OracleDown, &true);
    t.w.feed_set(F::PoolDown, &true);
    t.w.env.ledger().set_timestamp(NOW + 1_000_000);
    t.client().set_paused(&true);
    t.client().set_allowed(&t.lp1, &false);
    t.fails(|| t.client().try_quote(&ONE).is_err());
    assert_eq!(t.withdraw(&t.lp1, 300_000_000), (185_229_109, 100_000_000));
}

#[test]
fn failing_oracle_or_pool_aborts_the_call() {
    let t = T::opened();
    t.w.feed_set(F::OracleDown, &true);
    t.fails(|| t.client().try_exit(&t.seller, &ONE, &0, &u64::MAX).is_err());
    t.fails(|| t.client().try_deposit(&t.lp1, &ONE, &0).is_err());
    t.fails(|| t.client().try_rebase().is_err());
}

#[test]
fn full_withdrawal_leaves_nothing() {
    let t = T::opened();
    t.deposit(&t.lp2, 100_000_000);
    t.exit(12_345_678);
    t.withdraw(&t.lp2, t.client().lp_balance(&t.lp2));
    t.withdraw(&t.lp1, t.client().lp_balance(&t.lp1));
    let s = t.client().stats();
    assert_eq!((s.cash, s.held, s.lp_supply), (0, 0, 0));
    assert_eq!((t.usdc(&t.desk), t.asset(&t.desk)), (0, 0));
}

// ---- invariant 12: the asset cannot move ----

#[test]
fn frozen_desk() {
    let t = T::opened();
    t.sac().set_authorized(&t.desk, &false);
    t.refused(Error::Frozen, || t.try_exit(ONE));
    t.refused(Error::Frozen, || t.try_deposit(ONE));
    // The USDC leg does not move either.
    t.fails(|| t.client().try_withdraw(&t.lp1, &300_000_000, &0).is_err());

    t.sac().set_authorized(&t.desk, &true);
    assert_eq!(t.withdraw(&t.lp1, 300_000_000), (185_229_109, 100_000_000));
}

#[test]
fn frozen_lp() {
    let t = T::opened();
    t.sac().set_authorized(&t.lp1, &false);
    t.fails(|| t.client().try_withdraw(&t.lp1, &300_000_000, &0).is_err());
    t.sac().set_authorized(&t.lp1, &true);
    assert_eq!(t.withdraw(&t.lp1, 300_000_000), (185_229_109, 100_000_000));
}

#[test]
fn frozen_lp_can_still_take_a_cash_only_withdrawal() {
    let t = T::new();
    t.deposit(&t.lp1, 300_000_000);
    t.sac().set_authorized(&t.lp1, &false);
    assert_eq!(t.withdraw(&t.lp1, 300_000_000), (300_000_000, 0));
}

#[test]
fn lp_account_without_asset_trustline() {
    let t = T::new();
    let env = &t.w.env;
    let id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256([7; 32])));
    let key = xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
        account_id: id.clone(),
    });
    let entry = xdr::LedgerEntry {
        data: xdr::LedgerEntryData::Account(xdr::AccountEntry {
            account_id: id.clone(),
            balance: 1_000_000_000,
            flags: 0,
            home_domain: Default::default(),
            inflation_dest: None,
            num_sub_entries: 0,
            seq_num: xdr::SequenceNumber(0),
            thresholds: xdr::Thresholds([1; 4]),
            signers: Default::default(),
            ext: xdr::AccountEntryExt::V0,
        }),
        last_modified_ledger_seq: 0,
        ext: xdr::LedgerEntryExt::V0,
    };
    env.host()
        .add_ledger_entry(&Rc::new(key), &Rc::new(entry), None)
        .unwrap();
    let g: Address = xdr::ScAddress::Account(id).try_into_val(env).unwrap();

    t.usdc_admin().trust(&g);
    t.usdc_admin().mint(&g, &(30 * ONE));
    t.client().set_allowed(&g, &true);
    t.client().deposit(&g, &300_000_000, &0);
    t.client().exit(&t.seller, &100_000_000, &0, &u64::MAX);

    let before = (t.client().stats(), t.usdc(&g), t.usdc(&t.desk));
    assert!(t.client().try_withdraw(&g, &300_000_000, &0).is_err());
    assert_eq!((t.client().stats(), t.usdc(&g), t.usdc(&t.desk)), before);
    assert_eq!(t.client().lp_balance(&g), 300_000_000);

    t.sac().trust(&g);
    t.sac().set_authorized(&g, &true);
    assert_eq!(
        t.client().withdraw(&g, &300_000_000, &0),
        (185_229_109, 100_000_000)
    );
    assert_eq!(t.asset(&g), 100_000_000);
}

// ---- invariant 13: clawback ----

#[test]
fn clawback_is_booked_once_and_shared() {
    let t = T::opened();
    t.sac().clawback(&t.desk, &40_000_000);

    // Views use the lower figure without writing it.
    assert_eq!(t.client().stats().held, 60_000_000);
    t.client().quote(&ONE);
    assert_eq!(t.snapshot().held, 100_000_000);

    let basket = t.client().withdraw(&t.lp1, &300_000_000, &0);
    let env = &t.w.env;
    assert_eq!(
        t.desk_events(),
        [
            Loss { amount: 40_000_000 }.to_xdr(env, &t.desk),
            Withdraw {
                lp: t.lp1.clone(),
                lp_in: 300_000_000,
                c: 185_229_109,
                a: 60_000_000,
            }
            .to_xdr(env, &t.desk),
        ]
    );
    assert_eq!(basket, (185_229_109, 60_000_000));
    t.check();
}

#[test]
fn deposit_after_clawback_prices_on_reduced_assets() {
    let t = T::opened();
    t.sac().clawback(&t.desk, &40_000_000);
    let assets = 185_229_109 + 60_000_000 * P / S;
    let lp_out = t.client().deposit(&t.lp2, &100_000_000, &0);
    assert_eq!(
        t.desk_events(),
        [
            Loss { amount: 40_000_000 }.to_xdr(&t.w.env, &t.desk),
            Deposit {
                lp: t.lp2.clone(),
                usdc_in: 100_000_000,
                lp_out,
            }
            .to_xdr(&t.w.env, &t.desk),
        ]
    );
    assert_eq!(lp_out, 100_000_000 * 300_000_000 / assets);
    t.check();

    // Booked: the next call reports no second loss.
    t.client().exit(&t.seller, &ONE, &0, &u64::MAX);
    assert_eq!(t.desk_events().events().len(), 1);
}

// SYNC runs before READ, so a failing pool must undo the booked loss too.
#[test]
fn failing_pool_after_clawback_rolls_back_the_loss() {
    let t = T::opened();
    t.sac().clawback(&t.desk, &40_000_000);
    t.w.feed_set(F::PoolDown, &true);

    let before = t.snapshot();
    assert!(t.client().try_exit(&t.seller, &ONE, &0, &u64::MAX).is_err());
    assert_eq!(t.desk_events().events().len(), 0);
    assert_eq!(t.snapshot(), before);

    t.w.env.as_contract(&t.w.feed, || {
        t.w.env.storage().instance().remove(&F::PoolDown)
    });
    t.client().exit(&t.seller, &ONE, &0, &u64::MAX);
    let events = t.desk_events();
    assert_eq!(events.events().len(), 2); // one loss, one exit
    assert_eq!(
        events.events()[0],
        Loss { amount: 40_000_000 }.to_xdr(&t.w.env, &t.desk)
    );
}

// ---- large LP supply ----

/// Cash left after the fixture exit from this deposit is one stroop.
const DUST_DEPOSIT: i128 = 114_425_370;

/// Exit 10 in a fresh epoch, leaving `DUST_DEPOSIT - NET_ALL` = 1 stroop of cash.
fn exit_nearly_all_cash(t: &T, day: u64) {
    let now = NOW + day * 86_400;
    t.w.env.ledger().set_timestamp(now);
    t.w.set_price(P, now);
    assert_eq!(t.exit(100_000_000), DUST_DEPOSIT - 1);
}

/// Three rounds of exit, clawback and re-deposit. Each multiplies the LP supply
/// by about 10^8, until supply times cash no longer fits in an i128.
fn huge_supply() -> (T, i128) {
    let t = T::new();
    let mut supply = t.deposit(&t.lp1, DUST_DEPOSIT);
    for day in 0..3 {
        exit_nearly_all_cash(&t, day);
        t.sac().clawback(&t.desk, &100_000_000);
        supply += t.deposit(&t.lp1, DUST_DEPOSIT - 1);
    }
    assert_eq!(supply, DUST_DEPOSIT.pow(4));
    assert!(supply.checked_mul(DUST_DEPOSIT).is_none());
    (t, supply)
}

#[test]
fn huge_supply_full_withdrawal_pays_all_cash() {
    let (t, supply) = huge_supply();
    assert_eq!(t.withdraw(&t.lp1, supply), (DUST_DEPOSIT, 0));
}

#[test]
fn huge_supply_full_withdrawal_pays_all_shares() {
    let (t, supply) = huge_supply();
    exit_nearly_all_cash(&t, 3);
    assert_eq!(t.withdraw(&t.lp1, supply), (1, 100_000_000));
}

#[test]
fn huge_supply_deposit_succeeds() {
    let (t, supply) = huge_supply();
    // usdc_in * supply overflows i128, the quotient does not.
    let usdc_in = DUST_DEPOSIT - 1;
    let lp_out = supply / DUST_DEPOSIT * usdc_in;
    assert_eq!(t.deposit(&t.lp1, usdc_in), lp_out);
    assert_eq!(
        t.withdraw(&t.lp1, supply + lp_out),
        (DUST_DEPOSIT + usdc_in, 0)
    );
}

#[test]
fn deposit_is_refused_when_lp_out_does_not_fit() {
    let (t, _) = huge_supply();
    exit_nearly_all_cash(&t, 3);
    t.sac().clawback(&t.desk, &100_000_000);
    // One stroop of cash backs the whole supply.
    t.refused(Error::BadAmount, || t.try_deposit(DUST_DEPOSIT - 1));
}

#[test]
fn spot_above_i128_is_a_bad_pool() {
    let t = T::opened();
    t.w.set_reserves(1, i128::MAX as u128 / S as u128 + 1);
    assert_eq!(t.quote_err(), Some(Error::BadPool));
}

// ---- invariant 14: real auth entries ----

#[test]
fn admin_entries_need_the_admin() {
    let t = T::opened();
    let env = &t.w.env;
    let (c, admin, other) = (t.client(), t.w.admin.clone(), t.lp2.clone());
    let allow: Vec<Val> = (&t.seller, false).into_val(env);
    let pause: Vec<Val> = (true,).into_val(env);
    let none: Vec<Val> = ().into_val(env);
    t.w.set_price(P, TS + 1); // so a rebase would change the baseline
    let before = t.snapshot();

    env.set_auths(&[]);
    assert!(c.try_set_allowed(&t.seller, &false).is_err());
    assert!(c.try_set_paused(&true).is_err());
    assert!(c.try_rebase().is_err());

    t.sign(&other, "set_allowed", allow.clone(), &[]);
    assert!(c.try_set_allowed(&t.seller, &false).is_err());
    t.sign(&other, "set_paused", pause.clone(), &[]);
    assert!(c.try_set_paused(&true).is_err());
    t.sign(&other, "rebase", none.clone(), &[]);
    assert!(c.try_rebase().is_err());
    assert_eq!(t.snapshot(), before);

    // The same entries signed by the admin work.
    t.sign(&admin, "set_paused", pause, &[]);
    c.set_paused(&true);
    assert!(c.stats().paused);
    t.sign(&admin, "rebase", none, &[]);
    c.rebase();
    assert_eq!(t.snapshot().last.ts, TS + 1);
    t.sign(&admin, "set_allowed", allow, &[]);
    c.set_allowed(&t.seller, &false);
    let allowed: bool = env.as_contract(&t.desk, || {
        env.storage()
            .persistent()
            .get(&Key::Allowed(t.seller.clone()))
            .unwrap()
    });
    assert!(!allowed);
}

#[test]
fn user_entries_need_that_user() {
    let t = T::opened();
    let env = &t.w.env;
    let c = t.client();
    let other = t.lp2.clone();

    let exit_args: Vec<Val> = (&t.seller, ONE, 0i128, NOW).into_val(env);
    let deposit_args: Vec<Val> = (&t.lp1, ONE, 0i128).into_val(env);
    let withdraw_args: Vec<Val> = (&t.lp1, ONE, 0i128).into_val(env);
    let shares_in = [MockAuthInvoke {
        contract: &t.w.asset,
        fn_name: "transfer",
        args: (&t.seller, &t.desk, ONE).into_val(env),
        sub_invokes: &[],
    }];
    let usdc_in = [MockAuthInvoke {
        contract: &t.w.usdc,
        fn_name: "transfer",
        args: (&t.lp1, &t.desk, ONE).into_val(env),
        sub_invokes: &[],
    }];
    let before = t.snapshot();

    env.set_auths(&[]);
    assert!(c.try_exit(&t.seller, &ONE, &0, &NOW).is_err());
    assert!(c.try_deposit(&t.lp1, &ONE, &0).is_err());
    assert!(c.try_withdraw(&t.lp1, &ONE, &0).is_err());

    for signer in [&other, &t.w.admin] {
        t.sign(signer, "exit", exit_args.clone(), &shares_in);
        assert!(c.try_exit(&t.seller, &ONE, &0, &NOW).is_err());
        t.sign(signer, "deposit", deposit_args.clone(), &usdc_in);
        assert!(c.try_deposit(&t.lp1, &ONE, &0).is_err());
        t.sign(signer, "withdraw", withdraw_args.clone(), &[]);
        assert!(c.try_withdraw(&t.lp1, &ONE, &0).is_err());
    }
    assert_eq!(t.snapshot(), before);

    // The same entries signed by the right address work.
    t.sign(&t.seller, "exit", exit_args, &shares_in);
    c.exit(&t.seller, &ONE, &0, &NOW);
    t.sign(&t.lp1, "deposit", deposit_args, &usdc_in);
    c.deposit(&t.lp1, &ONE, &0);
    t.sign(&t.lp1, "withdraw", withdraw_args, &[]);
    c.withdraw(&t.lp1, &ONE, &0);
}

// ---- constructor, events, TTL ----

#[test]
fn constructor_rejects_bad_setups() {
    fn rejected(want: Error, change: impl FnOnce(&World, &mut Config)) {
        let w = World::new();
        let mut cfg = config();
        change(&w, &mut cfg);
        let err = panic::catch_unwind(panic::AssertUnwindSafe(|| w.deploy(&cfg)))
            .expect_err("deployed a bad setup");
        let msg = err.downcast_ref::<std::string::String>().unwrap();
        let code = std::format!("Error(Contract, #{})", want as u32);
        assert!(msg.contains(&code), "wanted {want:?}, got {msg}");
    }
    let bad = Error::BadConfig;

    rejected(bad, |_, c| c.max_assets = 0);
    rejected(bad, |_, c| c.max_held = 0);
    rejected(bad, |_, c| c.max_exit = -1);
    rejected(bad, |_, c| c.epoch_cap = 0);
    rejected(bad, |_, c| c.min_amount = 0);
    rejected(bad, |_, c| c.base_bps = 101);
    rejected(bad, |_, c| c.max_fee_bps = 10_001);
    rejected(bad, |_, c| c.max_fall_bps = 10_000);
    rejected(bad, |_, c| c.max_below_bps = 10_000);
    rejected(bad, |_, c| c.epoch_secs = 0);
    rejected(bad, |_, c| c.max_age = 0);
    rejected(bad, |w, _| w.feed_set(F::Decimals, &7u32));
    rejected(bad, |w, _| {
        w.feed_set(F::Base, &Asset::Other(symbol_short!("EUR")))
    });
    rejected(bad, |w, _| {
        w.feed_set(F::Tokens, &vec![&w.env, w.usdc.clone()])
    });
    rejected(bad, |w, _| {
        let other = Address::generate(&w.env);
        w.feed_set(F::Tokens, &vec![&w.env, w.usdc.clone(), other])
    });
    rejected(Error::Stale, |w, _| w.set_price(P, NOW - 50_401));
    rejected(Error::PoolDiverged, |w, _| w.set_spot(P * 2));
}

#[test]
fn token_order_in_the_pool_does_not_matter() {
    let w = World::new();
    w.feed_set(F::Tokens, &vec![&w.env, w.usdc.clone(), w.asset.clone()]);
    w.set_reserves(R_USDC, R_ASSET);
    let desk = w.deploy(&config());
    let c = ExitDeskClient::new(&w.env, &desk);
    let lp = Address::generate(&w.env);
    StellarAssetClient::new(&w.env, &w.usdc).mint(&lp, &ONE);
    StellarAssetClient::new(&w.env, &w.asset).set_authorized(&desk, &true);
    c.set_allowed(&lp, &true);
    c.deposit(&lp, &ONE, &0);
    assert_eq!(c.quote(&(ONE / 10)).spot, SPOT);
}

#[test]
fn entries_emit_their_events() {
    let t = T::new();
    let (env, c) = (&t.w.env, t.client());
    let one = |e: xdr::ContractEvent| assert_eq!(t.desk_events(), [e]);

    c.set_allowed(&t.lp1, &true);
    one(Allowed {
        addr: t.lp1.clone(),
        flag: true,
    }
    .to_xdr(env, &t.desk));
    c.set_paused(&false);
    one(Paused { flag: false }.to_xdr(env, &t.desk));
    c.deposit(&t.lp1, &300_000_000, &0);
    one(Deposit {
        lp: t.lp1.clone(),
        usdc_in: 300_000_000,
        lp_out: 300_000_000,
    }
    .to_xdr(env, &t.desk));
    c.exit(&t.seller, &100_000_000, &0, &u64::MAX);
    one(Exit {
        seller: t.seller.clone(),
        shares: 100_000_000,
        net: NET,
        fee: 403_109,
        bid: SPOT,
        p: P,
    }
    .to_xdr(env, &t.desk));
}

#[test]
fn writes_extend_ttl() {
    let t = T::opened();
    let env = &t.w.env;
    assert_eq!(
        env.deployer().get_contract_instance_ttl(&t.desk),
        TTL_EXTEND_TO
    );
    env.as_contract(&t.desk, || {
        let store = env.storage().persistent();
        assert_eq!(env.storage().instance().get_ttl(), TTL_EXTEND_TO);
        for key in [
            Key::Lp(t.lp1.clone()),
            Key::Allowed(t.lp1.clone()),
            Key::Allowed(t.seller.clone()),
        ] {
            assert_eq!(store.get_ttl(&key), TTL_EXTEND_TO);
        }
    });
}
