// Twelve ways to try to break the desk, and what it did about each.
import { motion } from 'motion/react';
import { ATTACKS, GROUPS } from '../chain/attacks.ts';
import { txUrl } from '../chain/net.ts';
import { CLAWBACK } from '../chain/roles.ts';
import { exact } from '../format.ts';
import { SPRING } from '../motion.ts';
import { External } from './Link.tsx';
import { Note } from './Note.tsx';
import type { DeskState } from './useDesk.ts';

export function Break({ desk }: { desk: DeskState }) {
  const { busy, progress, attack, tried, waiting, snapshot } = desk;
  const lent = snapshot!.lpCredit > 0n;
  const running = ATTACKS.find((a) => a.id === busy);
  // A refusal the item expected is the desk winning, so it reads as a pass.
  const blocked = attack?.held && attack.reason && ATTACKS.find((a) => a.id === attack.id)!.blocked;

  return (
    <>
      <p className="saleTop">{lent ? 'Each one is staged on your desk.' : 'Lend first'}</p>
      {GROUPS.map((group) => (
        <div key={group} className="group" role="group" aria-label={group}>
          <p className="groupName" aria-hidden="true">{group}</p>
          <div className="tiles four">
            {ATTACKS.filter((a) => a.group === group).map((a) => {
              // A clawback needs shares on the desk, so it needs a sale first.
              const needsSale = a.id === 'claw' && (snapshot!.deskShares < CLAWBACK || snapshot!.held < CLAWBACK);
              return (
                <button
                  key={a.id}
                  type="button"
                  data-id={a.id}
                  className={`tile glass ${tried[a.id] ? 'held' : ''}`}
                  disabled={!lent || needsSale || !!desk.unresolved || (!!busy && busy !== a.id)}
                  aria-busy={busy === a.id}
                  onClick={() => !busy && desk.breakIt(a.id)}
                >
                  {a.label}
                  {needsSale && lent && <small>Sell first</small>}
                  {tried[a.id] && <span className="sr">done</span>}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      <div className="result" role="status">
        {running && <p className="progressLine">{waiting ? 'Waiting for confirmation' : progress ?? running.label}</p>}
        {attack && !busy && (
          <motion.div key={attack.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={SPRING}>
            <div className="headline">
              <p className="verdict">
                {blocked ? `Blocked. ${blocked}` : attack.reason ? `Refused: ${attack.reason.name}` : attack.label}
              </p>
              {attack.held && <span className="passed">✓ Pass</span>}
            </div>
            {attack.reason && <p className="small proof">Contract error: {attack.reason.name}. Simulated only, nothing was sent.</p>}
            {attack.text && <p className="small">{attack.text}</p>}
            {attack.rows && (
              <table>
                <thead><tr><th scope="col"><span className="sr">Figure</span></th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
                <tbody>
                  {attack.rows.map((r) => (
                    <tr key={r.label}><th scope="row">{r.label}</th><td>{r.before}</td><td>{r.after}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            {attack.sale && (
              <p className="receipt">
                <span>Sold 10 DTF for {exact(BigInt(attack.sale.net))} TUSD</span>
                <External href={txUrl(attack.sale.hash)}>View transaction</External>
              </p>
            )}
            {attack.id === 'claw' && lent && (
              <button type="button" className="quiet glass" onClick={() => desk.act('withdraw')}>Take it back</button>
            )}
          </motion.div>
        )}
      </div>
      {/* The result above carries its own words; this shows withdrawals and errors. */}
      {!attack && !running && <Note desk={desk} receipts={['withdraw']} />}
    </>
  );
}
