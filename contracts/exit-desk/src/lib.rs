//! A seller sells a tokenized fund share to the desk for USDC at the lower of
//! oracle price and pool spot, less a fee. LPs supply the USDC, hold the shares
//! the desk buys, and withdraw their pro rata part of both.
//!
//! Amounts are stroops (7 decimals). Prices have 8 decimals.
#![no_std]
use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    symbol_short,
    token::{StellarAssetClient, TokenClient},
    Address, Env, IntoVal, Symbol, TryFromVal, Val, Vec, I256,
};

/// Price scale: 10^8.
const S: i128 = 100_000_000;
const BPS: i128 = 10_000;

const DAY: u32 = 17_280; // ledgers, at about 5 seconds each
const TTL_EXTEND_TO: u32 = 60 * DAY;
const TTL_THRESHOLD: u32 = TTL_EXTEND_TO - DAY;

// ---- what the desk reads from outside ----

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// SEP-40 price feed.
#[contractclient(name = "OracleClient")]
pub trait Oracle {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn base(env: Env) -> Asset;
    fn decimals(env: Env) -> u32;
}

/// Two token liquidity pool. Reserves are in the same order as the tokens.
#[contractclient(name = "PoolClient")]
pub trait Pool {
    fn get_tokens(env: Env) -> Vec<Address>;
    fn get_reserves(env: Env) -> Vec<u128>;
}

// ---- types ----

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub base_bps: u32,
    pub slope_bps: u32,
    pub max_fee_bps: u32,
    pub max_assets: i128,
    pub max_held: i128,
    pub max_exit: i128,
    pub epoch_cap: i128,
    pub epoch_secs: u64,
    pub min_amount: i128,
    pub max_age: u64,
    pub max_fall_bps: u32,
    pub max_rise_bps: u32,
    pub rise_bps_per_day: u32,
    pub max_below_bps: u32,
    pub max_above_bps: u32,
}

/// The last accepted oracle reading.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Last {
    pub price: i128,
    pub ts: u64,
}

/// USDC paid out to sellers in one time window.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Epoch {
    pub id: u64,
    pub used: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    pub nav: i128,
    pub spot: i128,
    pub bid: i128,
    pub gross: i128,
    pub fee_bps: u32,
    pub fee: i128,
    pub net: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Stats {
    pub cash: i128,
    pub held: i128,
    pub lp_supply: i128,
    pub paused: bool,
}

#[contracttype]
#[derive(Clone)]
pub enum Key {
    Admin,
    Usdc,
    Asset,
    Oracle,
    Pool,
    AssetIndex,
    Cfg,
    Paused,
    Cash,
    Held,
    LpSupply,
    Last,
    Epoch,
    Lp(Address),      // persistent
    Allowed(Address), // persistent
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadConfig = 1,
    Paused = 2,
    NotAllowed = 3,
    BadAmount = 4,
    Expired = 5,
    ExitTooLarge = 6,
    Frozen = 7,
    BadPrice = 8,
    Stale = 9,
    BadPool = 10,
    PoolDiverged = 11,
    PriceFell = 12,
    PriceJumped = 13,
    Slippage = 14,
    InsufficientCash = 15,
    InventoryCap = 16,
    EpochCap = 17,
    AssetCap = 18,
    PoolWipedOut = 19,
}

// ---- events ----

#[contractevent]
pub struct Allowed {
    #[topic]
    pub addr: Address,
    pub flag: bool,
}

#[contractevent]
pub struct Paused {
    pub flag: bool,
}

#[contractevent]
pub struct Rebased {
    pub p: i128,
    pub ts: u64,
}

#[contractevent]
pub struct Loss {
    pub amount: i128,
}

#[contractevent]
pub struct Exit {
    #[topic]
    pub seller: Address,
    pub shares: i128,
    pub net: i128,
    pub fee: i128,
    pub bid: i128,
    pub p: i128,
}

#[contractevent]
pub struct Deposit {
    #[topic]
    pub lp: Address,
    pub usdc_in: i128,
    pub lp_out: i128,
}

#[contractevent]
pub struct Withdraw {
    #[topic]
    pub lp: Address,
    pub lp_in: i128,
    pub c: i128,
    pub a: i128,
}

/// One checked reading of oracle and pool.
struct Market {
    p: i128,
    ts: u64,
    spot: i128,
    bid: i128,
}

#[contract]
pub struct ExitDesk;

#[contractimpl]
impl ExitDesk {
    pub fn __constructor(
        env: Env,
        admin: Address,
        usdc: Address,
        asset: Address,
        oracle: Address,
        pool: Address,
        cfg: Config,
    ) -> Result<(), Error> {
        check_config(&cfg)?;

        let feed = OracleClient::new(&env, &oracle);
        if feed.decimals() != 8 || feed.base() != Asset::Other(symbol_short!("USD")) {
            return Err(Error::BadConfig);
        }
        if TokenClient::new(&env, &usdc).decimals() != 7
            || TokenClient::new(&env, &asset).decimals() != 7
        {
            return Err(Error::BadConfig);
        }
        let tokens = PoolClient::new(&env, &pool).get_tokens();
        if asset == usdc || tokens.len() != 2 || !tokens.contains(&usdc) {
            return Err(Error::BadConfig);
        }
        let asset_index = tokens.first_index_of(&asset).ok_or(Error::BadConfig)?;

        set(&env, &Key::Admin, &admin);
        set(&env, &Key::Usdc, &usdc);
        set(&env, &Key::Asset, &asset);
        set(&env, &Key::Oracle, &oracle);
        set(&env, &Key::Pool, &pool);
        set(&env, &Key::AssetIndex, &asset_index);
        set(&env, &Key::Cfg, &cfg);
        set(&env, &Key::Paused, &false);
        set(&env, &Key::Cash, &0i128);
        set(&env, &Key::Held, &0i128);
        set(&env, &Key::LpSupply, &0i128);
        set(&env, &Key::Epoch, &Epoch { id: 0, used: 0 });

        let m = read(&env, &cfg)?;
        set_last(&env, &m);
        extend_instance(&env);
        Ok(())
    }

    pub fn set_allowed(env: Env, addr: Address, flag: bool) {
        get::<Address>(&env, &Key::Admin).require_auth();
        set_persistent(&env, &Key::Allowed(addr.clone()), &flag);
        extend_instance(&env);
        Allowed { addr, flag }.publish(&env);
    }

    pub fn set_paused(env: Env, flag: bool) {
        get::<Address>(&env, &Key::Admin).require_auth();
        set(&env, &Key::Paused, &flag);
        extend_instance(&env);
        Paused { flag }.publish(&env);
    }

    /// Accept the current reading as the new baseline, skipping the step band.
    pub fn rebase(env: Env) -> Result<(), Error> {
        get::<Address>(&env, &Key::Admin).require_auth();
        let cfg: Config = get(&env, &Key::Cfg);
        let m = read(&env, &cfg)?;
        order(&env, &m)?;
        set_last(&env, &m);
        extend_instance(&env);
        Rebased { p: m.p, ts: m.ts }.publish(&env);
        Ok(())
    }

    pub fn exit(
        env: Env,
        seller: Address,
        shares: i128,
        min_usdc_out: i128,
        valid_until: u64,
    ) -> Result<i128, Error> {
        seller.require_auth();
        let cfg: Config = get(&env, &Key::Cfg);
        if get(&env, &Key::Paused) {
            return Err(Error::Paused);
        }
        require_allowed(&env, &seller)?;
        let now = env.ledger().timestamp();
        if now > valid_until {
            return Err(Error::Expired);
        }
        if shares < cfg.min_amount {
            return Err(Error::BadAmount);
        }
        if shares > cfg.max_exit {
            return Err(Error::ExitTooLarge);
        }
        if min_usdc_out < 0 {
            return Err(Error::BadAmount);
        }
        require_desk_authorized(&env)?;

        let held = sync(&env);
        let m = read(&env, &cfg)?;
        let last = order(&env, &m)?;
        step(&cfg, &last, &m)?;
        let cash: i128 = get(&env, &Key::Cash);
        let q = price(&cfg, &m, cash, held, shares)?;

        if q.net <= 0 {
            return Err(Error::BadAmount);
        }
        if q.net < min_usdc_out {
            return Err(Error::Slippage);
        }
        if q.net > cash {
            return Err(Error::InsufficientCash);
        }
        if held + shares > cfg.max_held {
            return Err(Error::InventoryCap);
        }
        let id = now / cfg.epoch_secs;
        let epoch: Epoch = get(&env, &Key::Epoch);
        let used = if id == epoch.id { epoch.used } else { 0 };
        if used + q.net > cfg.epoch_cap {
            return Err(Error::EpochCap);
        }

        let desk = env.current_contract_address();
        token(&env, &Key::Asset).transfer(&seller, &desk, &shares);
        token(&env, &Key::Usdc).transfer(&desk, &seller, &q.net);

        set(&env, &Key::Held, &(held + shares));
        set(&env, &Key::Cash, &(cash - q.net));
        let used = used + q.net;
        set(&env, &Key::Epoch, &Epoch { id, used });
        set_last(&env, &m);
        extend_instance(&env);
        Exit {
            seller,
            shares,
            net: q.net,
            fee: q.fee,
            bid: m.bid,
            p: m.p,
        }
        .publish(&env);
        Ok(q.net)
    }

    pub fn deposit(env: Env, lp: Address, usdc_in: i128, min_lp_out: i128) -> Result<i128, Error> {
        lp.require_auth();
        let cfg: Config = get(&env, &Key::Cfg);
        if get(&env, &Key::Paused) {
            return Err(Error::Paused);
        }
        require_allowed(&env, &lp)?;
        if usdc_in < cfg.min_amount || min_lp_out < 0 {
            return Err(Error::BadAmount);
        }
        require_desk_authorized(&env)?;

        let held = sync(&env);
        let m = read(&env, &cfg)?;
        let last = order(&env, &m)?;
        step(&cfg, &last, &m)?;
        let cash: i128 = get(&env, &Key::Cash);
        let supply: i128 = get(&env, &Key::LpSupply);
        let assets = cash + held * m.p / S;
        let lp_out = if supply == 0 {
            usdc_in
        } else if assets == 0 {
            return Err(Error::PoolWipedOut);
        } else {
            mul_div(&env, usdc_in, supply, assets)?
        };
        if assets + usdc_in > cfg.max_assets {
            return Err(Error::AssetCap);
        }
        if lp_out <= 0 {
            return Err(Error::BadAmount);
        }
        if lp_out < min_lp_out {
            return Err(Error::Slippage);
        }

        let desk = env.current_contract_address();
        token(&env, &Key::Usdc).transfer(&lp, &desk, &usdc_in);

        set(&env, &Key::Cash, &(cash + usdc_in));
        set(&env, &Key::LpSupply, &(supply + lp_out));
        let balance = lp_of(&env, &lp) + lp_out;
        set_persistent(&env, &Key::Lp(lp.clone()), &balance);
        set_last(&env, &m);
        extend_instance(&env);
        Deposit {
            lp,
            usdc_in,
            lp_out,
        }
        .publish(&env);
        Ok(lp_out)
    }

    /// Reads no price, checks no allowlist and ignores pause.
    pub fn withdraw(
        env: Env,
        lp: Address,
        lp_in: i128,
        min_usdc_out: i128,
    ) -> Result<(i128, i128), Error> {
        lp.require_auth();
        let balance = lp_of(&env, &lp);
        if lp_in <= 0 || lp_in > balance || min_usdc_out < 0 {
            return Err(Error::BadAmount);
        }

        let held = sync(&env);
        let cash: i128 = get(&env, &Key::Cash);
        let supply: i128 = get(&env, &Key::LpSupply);
        let c = mul_div(&env, cash, lp_in, supply)?;
        let a = mul_div(&env, held, lp_in, supply)?;
        if c < min_usdc_out {
            return Err(Error::Slippage);
        }
        if c + a <= 0 {
            return Err(Error::BadAmount);
        }

        let desk = env.current_contract_address();
        if c > 0 {
            token(&env, &Key::Usdc).transfer(&desk, &lp, &c);
        }
        if a > 0 {
            token(&env, &Key::Asset).transfer(&desk, &lp, &a);
        }

        set(&env, &Key::Cash, &(cash - c));
        set(&env, &Key::Held, &(held - a));
        set(&env, &Key::LpSupply, &(supply - lp_in));
        set_persistent(&env, &Key::Lp(lp.clone()), &(balance - lp_in));
        extend_instance(&env);
        Withdraw { lp, lp_in, c, a }.publish(&env);
        Ok((c, a))
    }

    /// What `exit` would pay now. Ignores pause, allowlist and caps.
    pub fn quote(env: Env, shares: i128) -> Result<Quote, Error> {
        if shares <= 0 {
            return Err(Error::BadAmount);
        }
        let cfg: Config = get(&env, &Key::Cfg);
        let m = read(&env, &cfg)?;
        let last = order(&env, &m)?;
        step(&cfg, &last, &m)?;
        price(&cfg, &m, get(&env, &Key::Cash), seen_held(&env), shares)
    }

    pub fn stats(env: Env) -> Stats {
        Stats {
            cash: get(&env, &Key::Cash),
            held: seen_held(&env),
            lp_supply: get(&env, &Key::LpSupply),
            paused: get(&env, &Key::Paused),
        }
    }

    pub fn lp_balance(env: Env, addr: Address) -> i128 {
        lp_of(&env, &addr)
    }
}

// ---- shared steps ----

fn check_config(cfg: &Config) -> Result<(), Error> {
    let amounts = [
        cfg.max_assets,
        cfg.max_held,
        cfg.max_exit,
        cfg.epoch_cap,
        cfg.min_amount,
    ];
    let sane = amounts.iter().all(|&x| x > 0)
        && cfg.base_bps <= cfg.max_fee_bps
        && i128::from(cfg.max_fee_bps) <= BPS
        && i128::from(cfg.max_fall_bps) < BPS
        && i128::from(cfg.max_below_bps) < BPS
        && cfg.epoch_secs > 0
        && cfg.max_age > 0;
    if sane {
        Ok(())
    } else {
        Err(Error::BadConfig)
    }
}

/// SYNC: if the asset balance dropped (clawback), book the loss.
fn sync(env: &Env) -> i128 {
    let held: i128 = get(env, &Key::Held);
    let balance = token(env, &Key::Asset).balance(&env.current_contract_address());
    if balance < held {
        Loss {
            amount: held - balance,
        }
        .publish(env);
        set(env, &Key::Held, &balance);
        balance
    } else {
        held
    }
}

/// The same figure as SYNC, without writing.
fn seen_held(env: &Env) -> i128 {
    let held: i128 = get(env, &Key::Held);
    held.min(token(env, &Key::Asset).balance(&env.current_contract_address()))
}

/// READ: oracle and pool, with age and divergence checks.
fn read(env: &Env, cfg: &Config) -> Result<Market, Error> {
    let asset: Address = get(env, &Key::Asset);
    let o = OracleClient::new(env, &get(env, &Key::Oracle))
        .lastprice(&Asset::Stellar(asset))
        .ok_or(Error::BadPrice)?;
    if o.price <= 0 {
        return Err(Error::BadPrice);
    }
    let now = env.ledger().timestamp();
    if o.timestamp > now || now - o.timestamp > cfg.max_age {
        return Err(Error::Stale);
    }

    let r = PoolClient::new(env, &get(env, &Key::Pool)).get_reserves();
    if r.len() != 2 {
        return Err(Error::BadPool);
    }
    let i: u32 = get(env, &Key::AssetIndex);
    let r_asset = r.get_unchecked(i);
    let r_usdc = r.get_unchecked(1 - i);
    if r_asset == 0 || r_usdc == 0 {
        return Err(Error::BadPool);
    }
    let spot = i128::try_from(r_usdc * S as u128 / r_asset).map_err(|_| Error::BadPool)?;
    if spot <= 0 {
        return Err(Error::BadPool);
    }
    if spot * BPS < o.price * (BPS - i128::from(cfg.max_below_bps))
        || spot * BPS > o.price * (BPS + i128::from(cfg.max_above_bps))
    {
        return Err(Error::PoolDiverged);
    }

    Ok(Market {
        p: o.price,
        ts: o.timestamp,
        spot,
        bid: o.price.min(spot),
    })
}

/// ORDER: a reading may not be older than, or contradict, the last one.
fn order(env: &Env, m: &Market) -> Result<Last, Error> {
    let last: Last = get(env, &Key::Last);
    if m.ts < last.ts || (m.ts == last.ts && m.p != last.price) {
        return Err(Error::Stale);
    }
    Ok(last)
}

/// STEP: the price may only move a little since the last reading. `last` comes
/// from ORDER, so the timestamp of `m` is not older.
fn step(cfg: &Config, last: &Last, m: &Market) -> Result<(), Error> {
    let days = i128::from((m.ts - last.ts) / 86_400);
    let rise = i128::from(cfg.max_rise_bps) + i128::from(cfg.rise_bps_per_day) * days;
    if m.p * BPS < last.price * (BPS - i128::from(cfg.max_fall_bps)) {
        return Err(Error::PriceFell);
    }
    if m.p * BPS > last.price * (BPS + rise) {
        return Err(Error::PriceJumped);
    }
    Ok(())
}

/// PRICE: what the desk pays for `shares`. Fees round up, payouts round down.
fn price(cfg: &Config, m: &Market, cash: i128, held: i128, shares: i128) -> Result<Quote, Error> {
    let assets = cash + held * m.p / S;
    if assets == 0 {
        return Err(Error::InsufficientCash);
    }
    let gross = shares * m.bid / S;
    let exposure = (held + shares) * m.p / S;
    let slope = i128::from(cfg.slope_bps) * exposure.min(assets);
    let fee_bps = i128::from(cfg.max_fee_bps).min(i128::from(cfg.base_bps) + div_up(slope, assets));
    let fee = div_up(gross * fee_bps, BPS);
    Ok(Quote {
        nav: m.p,
        spot: m.spot,
        bid: m.bid,
        gross,
        fee_bps: fee_bps as u32,
        fee,
        net: gross - fee,
    })
}

/// floor(a * b / d) for non negative a and b and positive d. The product is
/// taken in 256 bits, since LP supply can be large. Refused if the result does
/// not fit.
fn mul_div(env: &Env, a: i128, b: i128, d: i128) -> Result<i128, Error> {
    I256::from_i128(env, a)
        .mul(&I256::from_i128(env, b))
        .div(&I256::from_i128(env, d))
        .to_i128()
        .ok_or(Error::BadAmount)
}

/// Division rounding up, for a >= 0 and b > 0.
fn div_up(a: i128, b: i128) -> i128 {
    (a + b - 1) / b
}

// ---- storage ----

fn get<T: TryFromVal<Env, Val>>(env: &Env, key: &Key) -> T {
    // Every instance key is written by the constructor.
    env.storage().instance().get(key).unwrap()
}

fn set<T: IntoVal<Env, Val>>(env: &Env, key: &Key, value: &T) {
    env.storage().instance().set(key, value);
}

fn set_persistent<T: IntoVal<Env, Val>>(env: &Env, key: &Key, value: &T) {
    env.storage().persistent().set(key, value);
    extend_persistent(env, key);
}

fn extend_persistent(env: &Env, key: &Key) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Extends the contract instance and its code.
fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn set_last(env: &Env, m: &Market) {
    let last = Last {
        price: m.p,
        ts: m.ts,
    };
    set(env, &Key::Last, &last);
}

fn lp_of(env: &Env, addr: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&Key::Lp(addr.clone()))
        .unwrap_or(0)
}

/// Used only by entries that write, so the allowlist entry is kept alive.
fn require_allowed(env: &Env, addr: &Address) -> Result<(), Error> {
    let key = Key::Allowed(addr.clone());
    if !env.storage().persistent().get(&key).unwrap_or(false) {
        return Err(Error::NotAllowed);
    }
    extend_persistent(env, &key);
    Ok(())
}

fn token<'a>(env: &Env, key: &Key) -> TokenClient<'a> {
    TokenClient::new(env, &get(env, key))
}

fn require_desk_authorized(env: &Env) -> Result<(), Error> {
    let asset = StellarAssetClient::new(env, &get(env, &Key::Asset));
    if asset.authorized(&env.current_contract_address()) {
        Ok(())
    } else {
        Err(Error::Frozen)
    }
}

#[cfg(test)]
mod test;
