// An interrupted send: what happens to a stored transaction after a reload.
import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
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
    .addOperation(operation()).setTimeout(60).build();
  tx.sign(source);
  const store = openStore(storage);
  store.data.pending[source.publicKey()] = { step: 'deposit', hash: 'ab', xdr: tx.toXDR(), maxTime: Number(tx.timeBounds!.maxTime) };
  store.save();
  return openStore(storage); // as after a reload
}

afterEach(() => vi.restoreAllMocks());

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
    .mockResolvedValueOnce({ status: 'NOT_FOUND' } as never)
    .mockResolvedValue({ status: 'SUCCESS' } as never);
  vi.spyOn(server, 'getLatestLedger').mockResolvedValue({ closeTime: '0' } as never);
  const send = vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING' } as never);

  const landed = await createSender(store, () => ({ tokens: [] })).reconcile(source.publicKey());

  expect(landed?.step).toBe('deposit');
  expect(send).toHaveBeenCalledOnce();
  expect((send.mock.calls[0][0] as { toXDR(): string }).toXDR()).toBe(stored);
});
