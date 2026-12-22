// A finished run to show when a desk cannot be launched. The transactions are
// those in the README, "npm run demo" on 17 Dec 2026. test/recorded.test.ts keeps them equal.
export const RECORDED_DESK = 'CABKFX5SPA364LIH2PW2WKL4OYE4HP5POTQ62WUZ3RE5CVZSOY2R7EJP';

export const RECORDED = [
  ['Deploy exit-desk', '9a7a82f421ff2414d147b8f2cb26510a49de0b94e86d81b737e98491b6b43009'],
  ['LP deposits 30 TUSD', 'ca7ec8ea8f30c599682bb17a7bd3bc3b263fc15d65a919179c3f66474c2011a2'],
  ['Seller sells 10 DTF for 11.4770891 TUSD', '9fcf46fbf0b2726dd476ec5931a6dd009f1a9ddbb8484fdc8f64bb818f7fc924'],
  ['LP withdraws 18.5229109 TUSD and 10 DTF', 'df5a3c9a3680e941a83bf445547176517d842f3b7e13da3685a0ccee65963219'],
] as const;
