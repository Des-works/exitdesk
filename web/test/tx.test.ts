// An interrupted send: what happens to a stored transaction after a reload.
import { Account, Asset, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { afterEach, expect, it, vi } from 'vitest';
import { server } from '../src/chain/net.ts';
import { openStore } from '../src/chain/store.ts';
import { createSender } from '../src/chain/tx.ts';

const source = Keypair.random();
const operation = () => Operation.bumpSequence({ bumpTo: '1' });

function interrupted() {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
  };
  const tx = new TransactionBuilder(new Account(source.publicKey(), '1'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(operation())
    .setTimebounds(1_000_000, 1_000_060)
    .build();
  tx.sign(source);
  const store = openStore(storage);
  store.data.pending[source.publicKey()] = { step: 'deposit', hash: 'ab', xdr: tx.toXDR(), maxTime: Number(tx.timeBounds!.maxTime) };
  store.save();
  return openStore(storage); // as after a reload
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('takes the outcome of a transaction that landed, and sends nothing', async () => {
  const store = interrupted();
  vi.spyOn(server, 'getTransaction').mockResolvedValue({ status: 'SUCCESS' } as never);
  const send = vi.spyOn(server, 'sendTransaction');
  const account = vi.spyOn(server, 'getAccount');
  const sender = createSender(store, () => ({ tokens: [] }));

  const sent = await sender.send({ step: 'deposit', source, operations: [operation()] });

  expect(sent.hash).toBe('ab');
  expect(send).not.toHaveBeenCalled();
  expect(account).not.toHaveBeenCalled(); // nothing new was built
  expect(store.data.pending).toEqual({});
});

it('sends the same envelope again when the network has not seen it', async () => {
  const store = interrupted();
  const stored = store.data.pending[source.publicKey()].xdr;
  vi.spyOn(server, 'getTransaction')
    .mockResolvedValueOnce({ status: 'NOT_FOUND', latestLedgerCloseTime: 0 } as never)
    .mockResolvedValue({ status: 'SUCCESS' } as never);
  vi.useFakeTimers({ now: Date.now() });
  const send = vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING' } as never);

  const waiting = createSender(store, () => ({ tokens: [] })).reconcile(source.publicKey());
  await vi.advanceTimersByTimeAsync(20_000);
  const landed = await waiting;

  expect(landed?.step).toBe('deposit');
  expect(send).toHaveBeenCalledOnce();
  expect((send.mock.calls[0][0] as { toXDR(): string }).toXDR()).toBe(stored);
});

const missing = (latest: number, oldest: number) =>
  ({ status: 'NOT_FOUND', latestLedgerCloseTime: latest, oldestLedgerCloseTime: oldest }) as never;

it('keeps the outcome of an action, so a reload can show it', async () => {
  const store = interrupted();
  vi.spyOn(server, 'getTransaction').mockResolvedValue({ status: 'SUCCESS' } as never);

  await createSender(store, () => ({ tokens: [] })).reconcile(source.publicKey());

  expect(store.data.outcome).toEqual({ step: 'deposit', hash: 'ab', value: undefined });
});

it('drops an envelope once the lookup has read past its time bound', async () => {
  const store = interrupted();
  const { maxTime } = store.data.pending[source.publicKey()];
  vi.spyOn(server, 'getTransaction').mockResolvedValue(missing(maxTime + 1, maxTime - 60));

  const landed = await createSender(store, () => ({ tokens: [] })).reconcile(source.publicKey());

  expect(landed).toEqual({ step: 'deposit', expired: true });
  expect(store.data.pending).toEqual({});
  expect(store.data.outcome).toEqual({ step: 'deposit', expired: true });
});

it('stays pending when history is short and the sequence number was used', async () => {
  const store = interrupted();
  const { maxTime } = store.data.pending[source.publicKey()];
  vi.spyOn(server, 'getTransaction').mockResolvedValue(missing(maxTime + 1, maxTime + 1));
  vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(source.publicKey(), '2') as never);
  const send = vi.spyOn(server, 'sendTransaction');
  vi.useFakeTimers({ now: Date.now() });

  const waiting = createSender(store, () => ({ tokens: [] })).reconcile(source.publicKey());
  const failed = expect(waiting).rejects.toThrow('The network did not answer');
  await vi.advanceTimersByTimeAsync(160_000);
  await failed;

  expect(Object.keys(store.data.pending)).toHaveLength(1);
  expect(send).not.toHaveBeenCalled();
});

it('does not trust history that starts after the signed lower bound', async () => {
  const store = interrupted();
  const { maxTime } = store.data.pending[source.publicKey()];
  // One second short of the lower bound: a ledger that took it may be gone.
  vi.spyOn(server, 'getTransaction').mockResolvedValue(missing(maxTime + 1, maxTime - 59));
  const account = vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(source.publicKey(), '1') as never);

  const landed = await createSender(store, () => ({ tokens: [] })).reconcile(source.publicKey());

  expect(account).toHaveBeenCalled(); // only the unused sequence number settled it
  expect(landed?.expired).toBe(true);
});

it('does not send a call whose fee is above what a transaction can carry', async () => {
  const store = openStore({ getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(source.publicKey(), '1'));
  vi.spyOn(server, 'getLatestLedger').mockResolvedValue({ closeTime: '1000000' } as never);
  // The fee testnet asked for one deploy on 22 Dec 2026.
  vi.spyOn(server, 'simulateTransaction').mockResolvedValue({ minResourceFee: '15623146174', result: { auth: [] } } as never);
  const send = vi.spyOn(server, 'sendTransaction');
  const call = Operation.createStellarAssetContract({ asset: new Asset('DTF', source.publicKey()) });

  await expect(createSender(store, () => ({ tokens: [] })).send({ step: 'market', source, operations: [call] }))
    .rejects.toThrow('The network is overloaded. This step needs 1,562 test XLM right now and one transaction can pay 429 at most.');

  expect(send).not.toHaveBeenCalled();
  expect(store.data.pending).toEqual({});
});
