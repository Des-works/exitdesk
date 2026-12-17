// The values of ../config/testnet.json and ../wasm/SHA256SUMS, copied so that
// web/ builds on its own. test/config.test.ts keeps them equal.
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const FRIENDBOT_URL = 'https://friendbot.stellar.org';
export const EXPLORER = 'https://stellar.expert/explorer/testnet';
export const REPO_URL = 'https://github.com/Des-works/exitdesk';

export const WASM = {
  desk: 'f1ef70de12247d75fb5aa4a95b968fb64625ca24492f44d1669b13bcb3b4b129',
  market: 'e72541c96d656ee0e46e056a80e8b2d56daacb7e6d9ffa4d330c05219f5d3aac',
};

// Three values differ from config/testnet.json. max_age is 90 seconds (50400),
// so that a stale price can be shown live. epoch_cap is 100 TUSD (25) and
// max_held 50 DTF (20), so that one visitor can play several sales.
export const DESK_CFG = {
  base_bps: 15,
  slope_bps: 50,
  max_fee_bps: 100,
  max_assets: 500000000n,
  max_held: 500000000n,
  max_exit: 100000000n,
  epoch_cap: 1000000000n,
  epoch_secs: 86400n,
  min_amount: 1000000n,
  max_age: 90n,
  max_fall_bps: 5,
  max_rise_bps: 10,
  rise_bps_per_day: 5,
  max_below_bps: 150,
  max_above_bps: 100,
};

export const MARKET = {
  price: 115697235n,
  reserve_asset: 1000000000000n,
  reserve_usdc: 1151740000000n,
};

export const LEND = 300000000n; // 30 TUSD
export const SELL = 100000000n; // 10 DTF
/** Republish the oracle price once it is this old, in seconds. */
export const REFRESH_AFTER = 45;

/** The real mode addresses listed in the README, read and never written. */
export const MAINNET = {
  rpcs: ['https://mainnet.sorobanrpc.com', 'https://rpc.lightsail.network'],
  usdy: 'CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP',
  usdc: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
  oracle: 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF',
  pool: 'CAFHLHGZXOVNCGFJ7DOXL7JDNMBCEZKDI3LS5NRQH3GXC7CSIMQZHUSM',
} as const;
