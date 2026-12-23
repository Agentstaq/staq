import { numberToHex, type Address, type Hash, type Hex } from "viem";

export interface Provider {
  request(call: { method: string; params?: readonly unknown[] }): Promise<unknown>;
  on?(event: string, listener: (value: unknown) => void): void;
  removeListener?(event: string, listener: (value: unknown) => void): void;
}

export interface FoundWallet {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly provider: Provider;
}

export interface GassedCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly gas: bigint;
}

export type Confirm = (hash: Hash) => Promise<void>;
export type Progress = (step: number, of: number, state: "asking" | "waiting") => void;

export class WalletProblem extends Error {}
export class Unconfirmed extends WalletProblem {}

const BASE = {
  chainId: "0x2105",
  chainName: "Base",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: ["https://mainnet.base.org"],
  blockExplorerUrls: ["https://basescan.org"],
};
const POLL_MS = 1_000;
const POLLS = 180;
const FAILED_POLLS = 30;
const rest = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms));

export function findWallets(target: Window, found: (wallets: readonly FoundWallet[]) => void): void {
  const wallets = new Map<string, FoundWallet>();
  target.addEventListener("eip6963:announceProvider", (event) => {
    const { info, provider } = (event as CustomEvent<{ info: { uuid: string; name: string; icon: string }; provider: Provider }>).detail;
    const icon = info.icon.startsWith("data:image/") ? { icon: info.icon } : {};
    wallets.set(info.uuid, { id: info.uuid, name: info.name, ...icon, provider });
    found([...wallets.values()]);
  });
  target.dispatchEvent(new Event("eip6963:requestProvider"));
  const only = (target as Window & { ethereum?: Provider }).ethereum;
  if (wallets.size === 0 && only !== undefined) found([{ id: "browser", name: "Browser wallet", provider: only }]);
}

export async function connect(provider: Provider): Promise<Address> {
  const accounts = await ask<Address[]>(provider, "eth_requestAccounts");
  if (accounts[0] === undefined) throw new WalletProblem("The wallet didn't share an address.");
  return accounts[0];
}

export function onAccountLeft(found: Provider, wallet: () => Address | undefined, left: () => void): void {
  found.on?.("accountsChanged", (accounts) => {
    const current = wallet();
    const first = Array.isArray(accounts) ? (accounts[0] as string | undefined) : undefined;
    if (current !== undefined && first?.toLowerCase() !== current.toLowerCase()) left();
  });
}

export async function send(
  provider: Provider,
  wallet: Address,
  calls: readonly GassedCall[],
  confirm: Confirm,
  progress: Progress,
  pause = rest
): Promise<Hash | undefined> {
  await useBase(provider);
  await sameAccount(provider, wallet);
  if (calls.length > 1 && (await sendsTogether(provider, wallet))) return sendTogether(provider, wallet, calls, progress, pause);

  let last: Hash | undefined;
  for (const [index, call] of calls.entries()) {
    await sameAccount(provider, wallet);
    await onBase(provider);
    progress(index + 1, calls.length, "asking");
    last = await ask<Hash>(provider, "eth_sendTransaction", [
      { from: wallet, to: call.to, data: call.data, value: numberToHex(call.value), gas: numberToHex(call.gas) },
    ]);
    progress(index + 1, calls.length, "waiting");
    await confirm(last);
  }
  return last;
}

async function useBase(provider: Provider): Promise<void> {
  if (await isOnBase(provider)) return;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: BASE.chainId }] });
  } catch (error) {
    if (codeOf(error) !== 4902) throw inWords(error);
    await ask(provider, "wallet_addEthereumChain", [BASE]);
  }
  await onBase(provider);
}

const isOnBase = async (provider: Provider): Promise<boolean> =>
  Number(await ask<string | number>(provider, "eth_chainId")) === Number(BASE.chainId);

async function onBase(provider: Provider): Promise<void> {
  if (!(await isOnBase(provider))) throw new WalletProblem("Switch your wallet to Base, then try again.");
}

async function sameAccount(provider: Provider, wallet: Address): Promise<void> {
  const accounts = await ask<string[]>(provider, "eth_accounts");
  if (accounts[0]?.toLowerCase() !== wallet.toLowerCase()) {
    throw new WalletProblem("Your wallet switched to another account. Connect again to continue.");
  }
}

async function sendsTogether(provider: Provider, wallet: Address): Promise<boolean> {
  try {
    const capabilities = (await provider.request({
      method: "wallet_getCapabilities",
      params: [wallet, [BASE.chainId]],
    })) as Record<string, { atomic?: { status?: string } }>;
    return capabilities[BASE.chainId]?.atomic?.status === "supported";
  } catch {
    return false;
  }
}

export const SENT_BUT_UNCONFIRMED =
  "Your wallet sent that, but it isn't confirmed yet, so I stopped there. Check your wallet's activity before trying again.";

interface BatchStatus {
  readonly status: number;
  readonly receipts?: readonly { readonly transactionHash: Hash }[];
}

async function sendTogether(
  provider: Provider,
  wallet: Address,
  calls: readonly GassedCall[],
  progress: Progress,
  pause: typeof rest
): Promise<Hash | undefined> {
  progress(1, 1, "asking");
  const sent = await ask<{ id: string }>(provider, "wallet_sendCalls", [
    {
      version: "2.0.0",
      chainId: BASE.chainId,
      from: wallet,
      atomicRequired: true,
      calls: calls.map(({ to, data, value }) => ({ to, data, value: numberToHex(value) })),
    },
  ]);
  progress(1, 1, "waiting");
  let failed = 0;
  for (let poll = 0; poll < POLLS && failed < FAILED_POLLS; poll += 1) {
    const answer = await ask<BatchStatus>(provider, "wallet_getCallsStatus", [sent.id]).catch(() => undefined);
    failed = answer === undefined ? failed + 1 : 0;
    const status = answer?.status ?? 0;
    if (status >= 400) throw new WalletProblem("The transaction failed, so nothing was swapped or moved.");
    if (status >= 200) return answer?.receipts?.at(-1)?.transactionHash;
    await pause(POLL_MS);
  }
  throw new Unconfirmed(SENT_BUT_UNCONFIRMED);
}

async function ask<Answer>(provider: Provider, method: string, params: readonly unknown[] = []): Promise<Answer> {
  try {
    return (await provider.request({ method, params })) as Answer;
  } catch (error) {
    throw inWords(error);
  }
}

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

function inWords(error: unknown): WalletProblem {
  if (codeOf(error) === 4001) return new WalletProblem("You said no in your wallet, so nothing more was sent.");
  if (codeOf(error) === -32002) return new WalletProblem("Your wallet already has a request open. Answer that one first.");
  return new WalletProblem("Your wallet couldn't do that. Open it, check it is unlocked, and try again.");
}
