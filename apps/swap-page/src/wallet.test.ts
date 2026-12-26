import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAddress, type Address, type Hash } from "viem";
import { Unconfirmed, WalletProblem, findWallets, onAccountLeft, send, type FoundWallet, type GassedCall, type Provider } from "./wallet.ts";

const WALLET = getAddress("0x2f9aF5b4F02e2c1aF9b5E1A7dA1bCf1b8Fa7e0c1".toLowerCase());
const OTHER = "0x00000000000000000000000000000000000000AA";
const call = (value: bigint): GassedCall => ({ to: WALLET, data: "0x01", value, gas: 21_000n });

interface Behaviour {
  chain?: string;
  accounts?: () => string[];
  atomic?: string;
  refuses?: Record<string, number>;
  status?: number;
  statusFails?: number;
}

function fakeWallet({ chain = "0x2105", accounts = () => [WALLET], atomic, refuses = {}, status = 200, statusFails = 0 }: Behaviour = {}) {
  const asked: { method: string; params: readonly unknown[] }[] = [];
  let current = chain;
  const provider: Provider = {
    async request({ method, params = [] }) {
      asked.push({ method, params });
      const code = refuses[method];
      if (code !== undefined) throw Object.assign(new Error("no"), { code });
      switch (method) {
        case "eth_accounts":
          return accounts();
        case "eth_chainId":
          return current;
        case "wallet_switchEthereumChain":
        case "wallet_addEthereumChain":
          current = "0x2105";
          return null;
        case "wallet_getCapabilities":
          if (atomic === undefined) throw Object.assign(new Error("unsupported"), { code: 4200 });
          return { "0x2105": { atomic: { status: atomic } } };
        case "wallet_sendCalls":
          return { id: "batch" };
        case "wallet_getCallsStatus":
          if (sentAs(method).length <= statusFails) throw Object.assign(new Error("hiccup"), { code: -32603 });
          return { status, receipts: [{ transactionHash: "0xbb" }] };
        default:
          return `0x${asked.length}`;
      }
    },
  };
  const methods = () => asked.map(({ method }) => method);
  const sentAs = (method: string) => asked.filter((each) => each.method === method);
  return { provider, methods, sentAs };
}

const confirmed = async () => {};
const quiet = () => {};
const sendWith = (provider: Provider, calls = [call(0n), call(7n)], confirm: (hash: Hash) => Promise<void> = confirmed) =>
  send(provider, WALLET as Address, calls, confirm, quiet, async () => {});

test("steps go one at a time, each confirmed before the next is asked for", async () => {
  const { provider, sentAs } = fakeWallet();
  const seen: number[] = [];
  await sendWith(provider, undefined, async () => void seen.push(sentAs("eth_sendTransaction").length));
  assert.deepEqual(seen, [1, 2]);
  assert.deepEqual(sentAs("eth_sendTransaction")[1]!.params, [
    { from: WALLET, to: WALLET, data: "0x01", value: "0x7", gas: "0x5208" },
  ]);
});

test("a step that fails on Base stops the rest", async () => {
  const { provider, sentAs } = fakeWallet();
  await assert.rejects(sendWith(provider, undefined, async () => Promise.reject(new WalletProblem("failed"))));
  assert.equal(sentAs("eth_sendTransaction").length, 1);
});

test("a wallet that can send everything together is asked once, all or nothing", async () => {
  const { provider, sentAs } = fakeWallet({ atomic: "supported" });
  assert.equal(await sendWith(provider), "0xbb");
  assert.equal(sentAs("eth_sendTransaction").length, 0);
  assert.equal((sentAs("wallet_sendCalls")[0]!.params[0] as { atomicRequired: boolean }).atomicRequired, true);
});

test("a wallet that would first have to upgrade the account is not pushed into it", async () => {
  const { provider, sentAs } = fakeWallet({ atomic: "ready" });
  await sendWith(provider);
  assert.equal(sentAs("wallet_sendCalls").length, 0);
});

test("a set that failed on Base is reported as failed", async () => {
  await assert.rejects(sendWith(fakeWallet({ atomic: "supported", status: 500 }).provider), /failed/);
});

test("nothing is sent on another chain, and Base is added when the wallet lacks it", async () => {
  const lacking = fakeWallet({ chain: "0x1", refuses: { wallet_switchEthereumChain: 4902 } });
  await sendWith(lacking.provider);
  assert.ok(lacking.methods().indexOf("wallet_addEthereumChain") < lacking.methods().indexOf("eth_sendTransaction"));

  const refusing = fakeWallet({ chain: "0x1", refuses: { wallet_switchEthereumChain: 4001 } });
  await assert.rejects(sendWith(refusing.provider), /You said no/);
  assert.equal(refusing.sentAs("eth_sendTransaction").length, 0);
});

test("switching account midway stops before the next step", async () => {
  let current = WALLET as string;
  const { provider, sentAs } = fakeWallet({ accounts: () => [current] });
  await assert.rejects(sendWith(provider, undefined, async () => void (current = OTHER)), /another account/);
  assert.equal(sentAs("eth_sendTransaction").length, 1);
});

test("wallets are listed as they announce themselves, and only picture data is used as an icon", () => {
  const target = new EventTarget() as unknown as Window;
  let found: readonly FoundWallet[] = [];
  findWallets(target, (wallets) => (found = wallets));
  const announce = (uuid: string, icon: string) =>
    target.dispatchEvent(
      new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid, name: uuid, icon }, provider: fakeWallet().provider } })
    );
  announce("a", "data:image/png;base64,AA");
  announce("b", "https://tracker.example/x.png");
  announce("a", "data:image/png;base64,AA");
  assert.deepEqual(found.map(({ id, icon }) => [id, icon]), [["a", "data:image/png;base64,AA"], ["b", undefined]]);
});

test("trouble reading the status of a set already sent is waited out, and never says to try again", async () => {
  const hiccup = fakeWallet({ atomic: "supported", statusFails: 5 });
  assert.equal(await sendWith(hiccup.provider), "0xbb");
  assert.equal(hiccup.sentAs("wallet_sendCalls").length, 1);

  const silent = fakeWallet({ atomic: "supported", statusFails: Infinity });
  await assert.rejects(sendWith(silent.provider), (error) => error instanceof Unconfirmed && /Your wallet sent that/.test(error.message));
});

test("only a change to another account, or to none, counts as leaving", () => {
  let announce: (accounts: unknown) => void = () => {};
  let left = 0;
  const provider: Provider = { request: async () => null, on: (_, listener) => void (announce = listener) };
  onAccountLeft(provider, () => WALLET, () => (left += 1));
  announce([WALLET]);
  announce([WALLET.toLowerCase(), OTHER]);
  assert.equal(left, 0);
  announce([OTHER]);
  announce([]);
  assert.equal(left, 2);
});
