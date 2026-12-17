use super::*;
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    IntoVal, Val,
};

const PRICE: i128 = 115_697_235;
const TS: u64 = 1_797_469_830;
const R_ASSET: u128 = 1_000_000_000_000;
const R_USDC: u128 = 1_151_740_000_000;

struct Setup {
    env: Env,
    id: Address,
    admin: Address,
    asset: Address,
    usdc: Address,
}

fn setup() -> Setup {
    let env = Env::default();
    let admin = Address::generate(&env);
    let asset = Address::generate(&env);
    let usdc = Address::generate(&env);
    let id = env.register(MockMarket, (&admin, &asset, &usdc));
    Setup {
        env,
        id,
        admin,
        asset,
        usdc,
    }
}

impl Setup {
    fn client(&self) -> MockMarketClient<'_> {
        MockMarketClient::new(&self.env, &self.id)
    }

    // One real auth entry for the next call, signed by `signer`.
    fn sign(&self, signer: &Address, fn_name: &str, args: Vec<Val>) {
        self.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &self.id,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
    }

    fn price_args(&self) -> Vec<Val> {
        (PRICE, TS).into_val(&self.env)
    }

    fn reserve_args(&self) -> Vec<Val> {
        (R_ASSET, R_USDC).into_val(&self.env)
    }

    fn reserve_of(&self, token: &Address) -> u128 {
        let i = self.client().get_tokens().first_index_of(token).unwrap();
        self.client().get_reserves().get_unchecked(i)
    }
}

#[test]
fn setters_fail_without_auth() {
    let s = setup();
    assert!(s.client().try_set_price(&PRICE, &TS).is_err());
    assert!(s.client().try_set_reserves(&R_ASSET, &R_USDC).is_err());
    assert_eq!(s.client().lastprice(&Asset::Stellar(s.asset.clone())), None);
    assert_eq!(s.client().get_reserves(), vec![&s.env, 0, 0]);
}

#[test]
fn setters_fail_for_wrong_signer() {
    let s = setup();
    let other = Address::generate(&s.env);

    s.sign(&other, "set_price", s.price_args());
    assert!(s.client().try_set_price(&PRICE, &TS).is_err());

    s.sign(&other, "set_reserves", s.reserve_args());
    assert!(s.client().try_set_reserves(&R_ASSET, &R_USDC).is_err());

    assert_eq!(s.client().lastprice(&Asset::Stellar(s.asset.clone())), None);
    assert_eq!(s.client().get_reserves(), vec![&s.env, 0, 0]);
}

#[test]
fn admin_sets_price() {
    let s = setup();
    s.sign(&s.admin, "set_price", s.price_args());
    s.client().set_price(&PRICE, &TS);
    assert_eq!(s.env.auths().len(), 1);
    assert_eq!(s.env.auths()[0].0, s.admin);

    assert_eq!(
        s.client().lastprice(&Asset::Stellar(s.asset.clone())),
        Some(PriceData {
            price: PRICE,
            timestamp: TS
        })
    );
}

#[test]
fn lastprice_is_none_for_other_assets() {
    let s = setup();
    s.sign(&s.admin, "set_price", s.price_args());
    s.client().set_price(&PRICE, &TS);

    assert_eq!(s.client().lastprice(&Asset::Stellar(s.usdc.clone())), None);
    assert_eq!(
        s.client().lastprice(&Asset::Other(symbol_short!("USD"))),
        None
    );
}

#[test]
fn oracle_metadata() {
    let s = setup();
    assert_eq!(s.client().base(), Asset::Other(symbol_short!("USD")));
    assert_eq!(s.client().decimals(), 8);
}

// Both constructor orders, so the sorted and the swapped branch both run.
#[test]
fn tokens_are_sorted_and_reserves_follow() {
    for swap in [false, true] {
        let mut s = setup();
        if swap {
            core::mem::swap(&mut s.asset, &mut s.usdc);
            s.id = s.env.register(MockMarket, (&s.admin, &s.asset, &s.usdc));
        }
        s.sign(&s.admin, "set_reserves", s.reserve_args());
        s.client().set_reserves(&R_ASSET, &R_USDC);

        let tokens = s.client().get_tokens();
        assert_eq!(tokens.len(), 2);
        assert!(tokens.get_unchecked(0) < tokens.get_unchecked(1));
        assert_eq!(s.client().get_reserves().len(), 2);
        assert_eq!(s.reserve_of(&s.asset), R_ASSET);
        assert_eq!(s.reserve_of(&s.usdc), R_USDC);
    }
}
