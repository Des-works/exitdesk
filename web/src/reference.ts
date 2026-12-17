// Fills the "Mainnet reference data" section, which stays hidden if no RPC answers.
import { mainnetReference } from './chain/mainnet.ts';

const whole = (v: bigint) => Math.round(Number(v) / 1e7).toLocaleString('en-US');

export async function showReference(section: HTMLElement) {
  const data = await mainnetReference();
  if (!data) return;
  const put = (id: string, text: string) => (section.querySelector(`#${id}`)!.textContent = text);
  put('ref-price', `${(Number(data.price) / 1e8).toFixed(6)} USD`);
  put('ref-time', new Date(data.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC');
  put('ref-usdy', `${whole(data.usdy)} USDY`);
  put('ref-usdc', `${whole(data.usdc)} USDC`);
  section.hidden = false;
}
