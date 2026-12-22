// Shown when setup fails: the page working, and transactions anyone can check.
import { contractUrl, txUrl } from '../chain/net.ts';
import { RECORDED, RECORDED_DESK } from '../recorded.ts';
import { External } from './Link.tsx';
import { useStill } from './useStill.ts';

export function Recorded() {
  const still = useStill();
  return (
    <section className="recorded" aria-labelledby="recorded-title">
      <h3 id="recorded-title">Meanwhile, a run that finished</h3>
      <p className="small">A recording of this page on testnet from 18 Dec 2026, not a live desk.</p>
      <video src="/flow.mp4" width={960} height={600} controls muted loop playsInline autoPlay={!still}
        aria-label="Launch a desk, lend, sell, then see a sale refused because the pool was pushed" />
      <p className="small">Transactions from the command line demo, 17 Dec 2026:</p>
      <ul>
        {RECORDED.map(([name, hash]) => <li key={hash}><External href={txUrl(hash)}>{name}</External></li>)}
        <li><External href={contractUrl(RECORDED_DESK)}>The desk contract</External></li>
      </ul>
    </section>
  );
}
