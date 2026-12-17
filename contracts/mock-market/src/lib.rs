//! Testnet stand-in for a SEP-40 price oracle and a two token pool.
//! The admin sets the price and the reserves. Not for real funds.
#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, vec, Address, Env, Vec};

const DAY: u32 = 17_280; // ledgers, at about 5 seconds each
const TTL_EXTEND_TO: u32 = 60 * DAY;
const TTL_THRESHOLD: u32 = TTL_EXTEND_TO - DAY;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(soroban_sdk::Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
enum Key {
    Admin,
    Asset,
    Usdc,
    Price,
    Reserves, // (r_asset, r_usdc)
}

#[contract]
pub struct MockMarket;

#[contractimpl]
impl MockMarket {
    pub fn __constructor(env: Env, admin: Address, asset: Address, usdc: Address) {
        let store = env.storage().instance();
        store.set(&Key::Admin, &admin);
        store.set(&Key::Asset, &asset);
        store.set(&Key::Usdc, &usdc);
        extend(&env);
    }

    pub fn set_price(env: Env, price: i128, ts: u64) {
        require_admin(&env);
        let data = PriceData {
            price,
            timestamp: ts,
        };
        env.storage().instance().set(&Key::Price, &data);
        extend(&env);
    }

    pub fn set_reserves(env: Env, r_asset: u128, r_usdc: u128) {
        require_admin(&env);
        env.storage()
            .instance()
            .set(&Key::Reserves, &(r_asset, r_usdc));
        extend(&env);
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        if asset != Asset::Stellar(get(&env, Key::Asset)) {
            return None;
        }
        env.storage().instance().get(&Key::Price)
    }

    pub fn base(_env: Env) -> Asset {
        Asset::Other(symbol_short!("USD"))
    }

    pub fn decimals(_env: Env) -> u32 {
        8
    }

    pub fn get_tokens(env: Env) -> Vec<Address> {
        let asset = get(&env, Key::Asset);
        let usdc = get(&env, Key::Usdc);
        if asset < usdc {
            vec![&env, asset, usdc]
        } else {
            vec![&env, usdc, asset]
        }
    }

    /// Same order as `get_tokens`. Zero until `set_reserves` is called.
    pub fn get_reserves(env: Env) -> Vec<u128> {
        let (r_asset, r_usdc): (u128, u128) = env
            .storage()
            .instance()
            .get(&Key::Reserves)
            .unwrap_or((0, 0));
        if get(&env, Key::Asset) < get(&env, Key::Usdc) {
            vec![&env, r_asset, r_usdc]
        } else {
            vec![&env, r_usdc, r_asset]
        }
    }
}

// Keys read here are written by the constructor.
fn get(env: &Env, key: Key) -> Address {
    env.storage().instance().get(&key).unwrap()
}

fn require_admin(env: &Env) {
    get(env, Key::Admin).require_auth();
}

fn extend(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

#[cfg(test)]
mod test;
