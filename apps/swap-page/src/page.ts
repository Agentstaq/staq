import { createPublicClient, erc20Abi, fallback, http, type Address } from "viem";
import { base } from "viem/chains";
import { parseTokenAmount, roundedUsd, usd } from "@staq/core";
import {
  PURPOSES,
  REFUSALS,
  STOCKS_FEES,
  STOCKS_RISK,
  SWAP_TOKENS,
  TOKEN_SYMBOLS,
  amountText,
  exact,
  planSwap,
  readSavings,
  type SavingsCall,
  type SavingsView,
  type SwapPlan,
  type SwapRequest,
  type TokenSymbol,
} from "@staq/swap";
import { confirmed } from "./confirmed.ts";
import {
  SENT_BUT_UNCONFIRMED,
  Unconfirmed,
  WalletProblem,
  connect,
  findWallets,
  onAccountLeft,
  send,
  type FoundWallet,
  type GassedCall,
  type Provider,
} from "./wallet.ts";

const RPC_URLS = ["https://base-rpc.publicnode.com", "https://mainnet.base.org"];
const TYPING_PAUSE_MS = 400;
const QUOTE_LIFE_MS = 20_000;
const GAS_MARGIN_PERCENT = 150n;

const client = createPublicClient({
  chain: base,
  batch: { multicall: true },
  transport: fallback(RPC_URLS.map((url) => http(url, { timeout: 15_000 }))),
});

const el = <E extends HTMLElement>(id: string): E => document.getElementById(id) as E;
const token = el<HTMLSelectElement>("token");
const amount = el<HTMLInputElement>("amount");
const slice = el<HTMLInputElement>("slice");
const intoSavings = el<HTMLInputElement>("into-savings");
const act = el<HTMLButtonElement>("act");

interface Connected {
  readonly wallet: Address;
  readonly provider: Provider;
}

let side: "buy" | "sell" = "buy";
let wallets: readonly FoundWallet[] = [];
let connected: Connected | undefined;
let savings: SavingsView | undefined;
let quoted: { readonly plan: SwapPlan; readonly asked: Asked; readonly key: string } | undefined;
let sellAll = false;
let quoteSpoke = false;
let busy = false;
let pricing = false;
let latest = 0;
let timer: number | undefined;
const watched = new WeakSet<Provider>();

const traded = (): TokenSymbol => token.value as TokenSymbol;
const given = (): TokenSymbol => (side === "buy" ? "USDC" : traded());
const key = (): string =>
  JSON.stringify([connected?.wallet, side, traded(), amount.value, slice.value, intoSavings.checked, sellAll]);

function say(text: string, tone: "plain" | "bad" | "good" = "plain", link?: string): void {
  const box = el("say");
  box.textContent = text;
  box.dataset.tone = tone;
  if (link === undefined) return;
  const anchor = document.createElement("a");
  anchor.href = link;
  anchor.target = "_blank";
  anchor.rel = "noreferrer";
  anchor.textContent = "See it on Basescan";
  box.append(" ", anchor);
}

function sayOfQuote(text: string): void {
  if (text !== "" || quoteSpoke) say(text, "bad");
  quoteSpoke = text !== "";
}

function draw(): void {
  const stocks = traded() === "DOZEN";
  const kept = side === "buy" && stocks && intoSavings.checked;
  for (const name of ["buy", "sell"] as const) el(name).setAttribute("aria-pressed", String(side === name));
  el("unit").textContent = given();
  el("all").hidden = connected === undefined;
  el("slice-text").textContent = `${slice.value}%`;
  el("into-savings-row").hidden = !(side === "buy" && stocks);
  el("stocks-note").hidden = !stocks;
  el("wallet").textContent = connected === undefined ? "" : `${connected.wallet.slice(0, 6)}…${connected.wallet.slice(-4)}`;

  const plan = quoted?.key === key() ? quoted.plan : undefined;
  el("quote").hidden = plan === undefined;
  if (plan !== undefined) {
    el("q-get").textContent = amountText(plan.to, plan.expectedOut);
    el("q-least").textContent = amountText(plan.to, plan.minimumOut);
    el("q-saved").textContent = usd(plan.saved);
    el("q-fee").textContent = plan.fee === 0n ? "None on $DOZEN" : usd(plan.fee);
    el("q-steps").textContent = plan.calls.length === 1 ? "1 transaction" : `Up to ${plan.calls.length} transactions`;
  }

  for (const id of ["buy", "sell", "token", "amount", "all", "slice", "into-savings"]) {
    el<HTMLInputElement>(id).disabled = busy;
  }
  act.disabled = busy || (connected !== undefined && plan === undefined);
  act.textContent = busy
    ? "Working…"
    : connected === undefined
      ? "Connect wallet"
      : plan === undefined
        ? readAmount() === undefined
          ? "Enter an amount"
          : pricing
            ? "Getting a price…"
            : "No price for this"
        : plan.saved > 0n || kept
          ? "Swap and save"
          : "Swap";

  const holdsSavings = savings !== undefined && savings.withdrawAll.length > 0;
  el("savings").hidden = !holdsSavings;
  if (savings !== undefined && holdsSavings) {
    el("s-usdc").textContent = roundedUsd(savings.usdc);
    el("s-stocks").textContent = savings.stocks === 0n ? "" : `plus ${amountText("DOZEN", savings.stocks)}`;
    el("s-fee").hidden = savings.earning === 0n;
  }
  el<HTMLButtonElement>("withdraw").disabled = busy;
}

const readAmount = (): SwapRequest["amount"] | undefined => {
  if (sellAll) return "all";
  const units = parseTokenAmount(amount.value.trim(), SWAP_TOKENS[given()].decimals);
  return units === undefined || units === 0n ? undefined : { units };
};

type Asked = Omit<SwapRequest, "nowSeconds">;

function readForm(): Asked | undefined {
  const chosen = readAmount();
  if (connected === undefined || chosen === undefined) return undefined;
  return {
    wallet: connected.wallet,
    from: given(),
    to: side === "buy" ? traded() : "USDC",
    amount: chosen,
    saving: slice.value === "0" ? undefined : { bps: BigInt(slice.value) * 100n },
    keepInSavings: side === "buy" && traded() === "DOZEN" && intoSavings.checked,
  };
}

async function plan(asked: Asked): Promise<SwapPlan | string> {
  const { timestamp } = await client.getBlock();
  const result = await planSwap(client, { ...asked, nowSeconds: timestamp });
  return result.kind === "swap" ? result : REFUSALS[result.reason];
}

async function quote(): Promise<void> {
  window.clearTimeout(timer);
  const turn = ++latest;
  const formKey = key();
  const asked = readForm();
  pricing = asked !== undefined;
  draw();
  if (asked === undefined) return;
  try {
    const answer = await plan(asked);
    if (turn !== latest || busy) return;
    if (typeof answer === "string") {
      quoted = undefined;
      sayOfQuote(answer);
    } else {
      quoted = { plan: answer, asked, key: formKey };
      const unsaved = answer.saved === 0n && !answer.keptInSavings && asked.saving !== undefined;
      sayOfQuote(unsaved ? "Nothing is saved this time: opening your savings needs a little USDC in the wallet first." : "");
    }
  } catch {
    if (turn !== latest || busy) return;
    quoted = undefined;
    sayOfQuote("Base can't be read right now. Trying again shortly.");
  }
  pricing = false;
  draw();
  timer = window.setTimeout(quote, QUOTE_LIFE_MS);
}

function changed(): void {
  window.clearTimeout(timer);
  latest += 1;
  say("");
  pricing = true;
  draw();
  timer = window.setTimeout(quote, TYPING_PAUSE_MS);
}

type PlainCall = Omit<GassedCall, "gas">;

async function tested(wallet: Address, calls: readonly PlainCall[]): Promise<GassedCall[] | undefined> {
  const { results } = await client
    .simulateCalls({ account: wallet, calls: calls.map(({ to, data, value }) => ({ to, data, value })) })
    .catch(() => {
      throw new WalletProblem("This couldn't be tested first, so nothing was sent. Try again in a minute.");
    });
  if (results.some((result) => result.status !== "success")) return undefined;
  return calls.map((call, index) => ({
    to: call.to,
    data: call.data,
    value: call.value,
    gas: (results[index]!.gasUsed * GAS_MARGIN_PERCENT) / 100n,
  }));
}

const readFirst = <Answer>(reading: Promise<Answer>): Promise<Answer> =>
  reading.catch(() => {
    throw new WalletProblem("Base can't be read right now, so nothing was sent. Try again in a minute.");
  });

const confirm = async (hash: `0x${string}`): Promise<void> => {
  const status = await confirmed((sent) => client.getTransactionReceipt({ hash: sent }), hash);
  if (status === "unknown") {
    throw new Unconfirmed(SENT_BUT_UNCONFIRMED);
  }
  if (status === "reverted") throw new WalletProblem("That transaction failed on Base. Nothing after it was sent.");
};

const scan = (hash: string | undefined): string | undefined => (hash === undefined ? undefined : `https://basescan.org/tx/${hash}`);

async function working(job: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  window.clearTimeout(timer);
  draw();
  try {
    await job();
  } catch (error) {
    say(error instanceof WalletProblem ? error.message : "Something went wrong. Check your wallet's activity before trying again.", "bad");
  } finally {
    busy = false;
    quoteSpoke = false;
    void quote();
  }
}

function emptyForm(): void {
  quoted = undefined;
  amount.value = "";
  sellAll = false;
}

const swap = (): Promise<void> =>
  working(async () => {
    const shown = quoted?.key === key() ? quoted : undefined;
    if (connected === undefined || shown === undefined) return;
    const { wallet, provider } = connected;
    say("Checking the price once more…");
    const fresh = await readFirst(
      plan({ ...shown.asked, amount: { units: shown.plan.amountIn }, atLeast: shown.plan.minimumOut })
    );
    if (typeof fresh === "string") {
      quoted = undefined;
      throw new WalletProblem(fresh === REFUSALS.price_moved ? "The price moved. Here comes a fresh quote to look at." : fresh);
    }
    if (fresh.saved === 0n && shown.plan.saved > 0n) {
      quoted = undefined;
      throw new WalletProblem("Your wallet changed, so nothing would be saved now. Here comes a fresh quote to look at.");
    }
    const calls = await tested(wallet, fresh.calls);
    if (calls === undefined) throw new WalletProblem("A test run of this failed, so nothing was sent. The price may have moved. Try again.");
    const hash = await send(provider, wallet, calls, confirm, (step, of, state) => {
      const doing = of === 1 ? "Swap" : `Step ${step} of ${of}: ${PURPOSES[fresh.calls[step - 1]!.purpose](fresh)}`;
      say(state === "asking" ? `${doing}. Approve it in your wallet.` : `${doing}. Waiting for Base…`);
    }).catch((error: unknown) => {
      if (error instanceof Unconfirmed) emptyForm();
      throw error;
    });
    emptyForm();
    const saved = fresh.keptInSavings ? " It is in your savings." : fresh.saved > 0n ? ` About ${usd(fresh.saved)} went into your savings.` : "";
    say(`Done. You got at least ${amountText(fresh.to, fresh.minimumOut)}.${saved}`, "good", scan(hash));
    await refreshSavings();
  });

async function payable(wallet: Address, wanted: readonly SavingsCall[]): Promise<{ calls: GassedCall[]; all: boolean }> {
  const parts = await Promise.all(
    wanted.map(async (call) => {
      const whole = await tested(wallet, [call]);
      if (whole !== undefined) return { calls: whole, all: true };
      return { calls: (call.ifRefused && (await tested(wallet, [call.ifRefused]))) ?? [], all: false };
    })
  );
  return { calls: parts.flatMap((part) => part.calls), all: parts.every((part) => part.all) };
}

const withdraw = (): Promise<void> =>
  working(async () => {
    if (connected === undefined) return;
    const { wallet, provider } = connected;
    const { withdrawAll } = await readFirst(readSavings(client, wallet));
    if (withdrawAll.length === 0) return;
    const { calls, all } = await payable(wallet, withdrawAll);
    if (calls.length === 0) {
      throw new WalletProblem("None of it can be withdrawn right now, so nothing was sent. The lending vault may be short of cash for a moment. Try again later.");
    }
    const hash = await send(provider, wallet, calls, confirm, (step, of, state) =>
      say(`Withdrawing${of === 1 ? "" : `, step ${step} of ${of}`}. ${state === "asking" ? "Approve it in your wallet." : "Waiting for Base…"}`)
    );
    say(
      all
        ? "Done. Your savings are back in your wallet."
        : "Done, except for a part that can't be withdrawn right now. It stays in your savings. The lending vault may be short of cash, so try again later.",
      "good",
      scan(hash)
    );
    await refreshSavings();
  });

async function refreshSavings(): Promise<void> {
  const wallet = connected?.wallet;
  const read = wallet === undefined ? undefined : await readSavings(client, wallet).catch(() => savings);
  if (connected?.wallet === wallet) savings = read;
  draw();
}

function disconnect(): void {
  connected = undefined;
  savings = undefined;
  quoted = undefined;
  latest += 1;
  draw();
}

const use = (found: FoundWallet): Promise<void> =>
  working(async () => {
    el<HTMLDialogElement>("wallets").close();
    connected = { wallet: await connect(found.provider), provider: found.provider };
    if (!watched.has(found.provider)) {
      watched.add(found.provider);
      const { provider } = found;
      onAccountLeft(provider, () => (connected?.provider === provider ? connected.wallet : undefined), disconnect);
    }
    say("");
    void refreshSavings();
  });

function chooseWallet(): void {
  if (wallets.length === 0) {
    say("No wallet found. Install one such as Rabby, MetaMask or Base, or open this page in your wallet app's browser.", "bad");
    return;
  }
  if (wallets.length === 1) return void use(wallets[0]!);
  el("wallet-list").replaceChildren(
    ...wallets.map((found) => {
      const button = document.createElement("button");
      button.type = "button";
      if (found.icon !== undefined) {
        const icon = document.createElement("img");
        icon.src = found.icon;
        icon.alt = "";
        button.append(icon);
      }
      button.append(found.name);
      button.addEventListener("click", () => void use(found));
      return button;
    })
  );
  el<HTMLDialogElement>("wallets").showModal();
}

async function fillAll(): Promise<void> {
  if (connected === undefined) return;
  const symbol = given();
  const { wallet } = connected;
  const held =
    symbol === "ETH"
      ? await client.getBalance({ address: wallet })
      : await client.readContract({ address: SWAP_TOKENS[symbol].address, abi: erc20Abi, functionName: "balanceOf", args: [wallet] });
  if (busy || symbol !== given()) return;
  amount.value = exact(symbol, held);
  sellAll = true;
  changed();
}

function start(): void {
  const asked = new URLSearchParams(location.search).get("token")?.toLowerCase();
  for (const symbol of TOKEN_SYMBOLS.filter((each) => each !== "USDC")) {
    const option = document.createElement("option");
    option.value = symbol;
    option.textContent = `${symbol === "DOZEN" ? "$DOZEN" : symbol}, ${SWAP_TOKENS[symbol].name}`;
    option.selected = symbol.toLowerCase() === asked;
    token.append(option);
  }
  el("stocks-note").textContent = `${STOCKS_FEES} ${STOCKS_RISK}`;
  const typed = () => {
    sellAll = false;
    changed();
  };
  const turn = (to: "buy" | "sell") => () => {
    side = to;
    amount.value = "";
    typed();
  };
  el("buy").addEventListener("click", turn("buy"));
  el("sell").addEventListener("click", turn("sell"));
  token.addEventListener("change", () => {
    if (side === "sell") amount.value = "";
    typed();
  });
  amount.addEventListener("input", typed);
  slice.addEventListener("input", changed);
  intoSavings.addEventListener("change", changed);
  el("all").addEventListener("click", () => void fillAll().catch(() => say("Base can't be read right now. Try again.", "bad")));
  act.addEventListener("click", () => (connected === undefined ? chooseWallet() : void swap()));
  el("withdraw").addEventListener("click", () => void withdraw());
  el("close-wallets").addEventListener("click", () => el<HTMLDialogElement>("wallets").close());
  findWallets(window, (found) => (wallets = found));
  draw();
}

start();
