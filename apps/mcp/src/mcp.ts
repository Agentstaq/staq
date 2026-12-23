import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { getAddress, type Hash, type Hex } from "viem";
import { z } from "zod";
import { TX_TYPES } from "@staq/core";
import { ApiRefusal } from "./api.ts";
import { DEFAULT_BUDGET_USD, DEFAULT_PERCENT, MAX_BUDGET_USD, MIN_BUDGET_USD, type Staq } from "./staq.ts";
import { TOKEN_SYMBOLS } from "@staq/swap";
import type { Profile } from "./profiles.ts";
import { refused, render, type Reply } from "./reply.ts";
import { readableByEveryAi } from "./schema.ts";

const wallet = z
  .string()
  .regex(/^0x[a-fA-F0-9]{40}$/, "a wallet address: 0x and 40 hex characters")
  .transform((value) => getAddress(value.toLowerCase()))
  .describe("The user's own wallet address on Base");
const hash = z
  .string()
  .regex(/^0x[a-fA-F0-9]{64}$/, "a transaction hash: 0x and 64 hex characters")
  .transform((value) => value.toLowerCase() as Hash);
const hashes = z.array(hash).min(1).max(20);
const percent = z.number().positive().describe("Percent of each trade to save, 0.01 to 50. 10 means 10%.");
const dollarsPerTrade = z.number().positive().describe("A fixed dollar amount per trade, instead of a percent");
const tradeTypes = z.array(z.enum(TX_TYPES)).min(1).describe("Which transactions save. Default: buy, sell and send.");
const walletCanSign = z
  .boolean()
  .describe("false if the connected wallet can send transactions but not sign plain messages (personal_sign). Default true.");
const sentTxHashes = hashes.describe("Hashes of the transactions this tool asked for, once the wallet has sent them");
const budgetUsd = z
  .number()
  .positive()
  .describe(`The most STAQ may save in total, in dollars, $${MIN_BUDGET_USD} to $${MAX_BUDGET_USD.toLocaleString("en-US")}`);

const readsOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const preparesOnly = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const preparesAnew = { ...preparesOnly, idempotentHint: false };

const amount = z
  .union([z.string(), z.number().transform(String)])
  .meta({ type: "string" })
  .describe('How much of the token being sold, as a plain number such as "0.05", or "all"');
const token = z.enum(TOKEN_SYMBOLS);
const TITLE = "STAQ";

export interface ServerOptions {
  readonly profile: Profile;
  readonly swaps: boolean;
}

export function createStaqServer(staq: Staq, { profile, swaps }: ServerOptions): McpServer {
  const server = new McpServer({ name: "staq", title: TITLE, version: "2.0.0" }, { instructions: profile.instructions });
  registerStocks(server, staq);
  if (profile.viewOnly) registerViewOnlyStatus(server, staq);
  else {
    registerSaving(server, staq);
    if (swaps) registerSwap(server, staq);
  }
  return server;
}

function registerStocks(server: McpServer, staq: Staq): void {
  server.registerTool(
    "staq_stocks",
    {
      title: "Look up the stock index",
      description:
        "Use this when the user asks about DOZEN, STAQ's index of 12 US stocks: its price, stocks, fees, whether it can be traded now, and how much a wallet holds.",
      inputSchema: readableByEveryAi({ wallet: wallet.optional() }),
      annotations: readsOnly,
    },
    (input) => answer(() => staq.stocks(input))
  );
}

function registerViewOnlyStatus(server: McpServer, staq: Staq): void {
  server.registerTool(
    "staq_status",
    {
      title: "Look up savings",
      description:
        "Use this when the user asks how much a wallet has saved with STAQ, what is earning interest, or what its saving rule is. Without a wallet, explains STAQ.",
      inputSchema: readableByEveryAi({ wallet: wallet.optional() }),
      annotations: readsOnly,
    },
    (input) => answer(() => staq.viewOnlyStatus(input))
  );
}

function registerSwap(server: McpServer, staq: Staq): void {
  server.registerTool(
    "staq_swap",
    {
      title: "Swap and save",
      description:
        "Swaps between USDC and ETH, cbBTC (Bitcoin), AERO, VIRTUAL, BNKR or DOZEN (12 US stocks), saving a slice in the same transaction. $1 to $1,000. The first call only returns a quote to show the user: call it again as told once they agree. One side must be USDC.",
      inputSchema: readableByEveryAi({
        wallet,
        from: token.describe("The token to sell"),
        to: token.describe("The token to buy"),
        amount: amount.optional(),
        amountUsd: z.number().optional().describe("Or the size in dollars, such as 50"),
        savePercent: z
          .number()
          .optional()
          .describe("Percent of the swap to save, 0 to 50. Leave out to follow the user's saving rule. 0 saves nothing."),
        saveUsd: z.number().optional().describe("Or a fixed dollar amount to save from this swap, instead of a percent"),
        keepInSavings: z
          .boolean()
          .optional()
          .describe("true to put the DOZEN bought straight into the user's savings instead of the wallet"),
        atLeast: z.string().optional().describe("From the quote: the least the user agreed to receive"),
        userAgreed: z.boolean().optional().describe("true only after the user said yes to the quote"),
      }),
      annotations: preparesAnew,
    },
    (input) => answer(() => staq.swap(input))
  );
}

function registerSaving(server: McpServer, staq: Staq): void {
  server.registerTool(
    "staq_status",
    {
      title: "Check savings",
      description:
        "Savings, the saving rule, budget left, what is blocking saves, and trades that were missed. Without a wallet, explains STAQ.",
      inputSchema: readableByEveryAi({ wallet: wallet.optional() }),
      annotations: readsOnly,
    },
    (input) => answer(() => staq.status(input))
  );

  server.registerTool(
    "staq_plan",
    {
      title: "Plan saving",
      description: `Turns a request like "save 10% of my trades" into a plan to show the user. Changes nothing. Defaults: ${DEFAULT_PERCENT}% and a $${DEFAULT_BUDGET_USD} budget.`,
      inputSchema: readableByEveryAi({
        wallet: wallet.optional(),
        percent: percent.optional(),
        dollarsPerTrade: dollarsPerTrade.optional(),
        budgetUsd: budgetUsd.optional(),
        tradeTypes: tradeTypes.optional(),
        walletCanSign: walletCanSign.optional(),
      }),
      annotations: readsOnly,
    },
    (input) => answer(() => staq.plan(input))
  );

  server.registerTool(
    "staq_setup",
    {
      title: "Switch saving on or change it",
      description:
        "Switches saving on, changes the rule, or sets a new budget, after the user agreed. Call it again as told until it says done: it always returns only what is left to do.",
      inputSchema: readableByEveryAi({
        wallet,
        percent: percent.optional(),
        dollarsPerTrade: dollarsPerTrade.optional(),
        budgetUsd: budgetUsd.optional(),
        tradeTypes: tradeTypes.optional(),
        walletCanSign: walletCanSign.optional(),
        userAgreed: z.boolean().optional().describe("true only after the user said yes to this exact rule and budget"),
        sentTxHashes: sentTxHashes.optional(),
      }),
      annotations: preparesOnly,
    },
    (input) => answer(() => staq.setup(input))
  );

  server.registerTool(
    "staq_report_trade",
    {
      title: "Save after a trade",
      description:
        "Call after EVERY buy, sell or send the user's wallet makes, with its transaction hash. Returns the save to send. Without a hash, finds saves missed in the last 24 hours. Safe to repeat: a trade can only save once.",
      inputSchema: readableByEveryAi({
        wallet,
        tradeTxHash: hash.optional().describe("The trade's transaction hash. Leave out to look for missed saves."),
        percent: percent.optional().describe("Only for wallets that can't sign messages: the percent the user chose"),
        dollarsPerTrade: dollarsPerTrade
          .optional()
          .describe("Only for wallets that can't sign messages: the fixed amount the user chose"),
        tradeTypes: tradeTypes.optional().describe("Only for wallets that can't sign messages"),
      }),
      annotations: preparesOnly,
    },
    (input) => answer(() => staq.reportTrade(input))
  );

  server.registerTool(
    "staq_now",
    {
      title: "Save an amount now",
      description:
        'For "Staq $100 for me right now". The amount must come from the user. Call once per request: calling again makes a second save.',
      inputSchema: readableByEveryAi({ wallet, amountUsd: z.number().positive().describe("Dollars of USDC to save now") }),
      annotations: preparesAnew,
    },
    (input) => answer(() => staq.saveNow(input))
  );

  server.registerTool(
    "staq_claim",
    {
      title: "Withdraw savings",
      description: "Withdraws savings to the user's own wallet, never anywhere else. Give a dollar amount, or everything: true.",
      inputSchema: readableByEveryAi({
        wallet,
        amountUsd: z.number().positive().optional().describe("Dollars of USDC to withdraw"),
        everything: z.boolean().optional().describe("true to withdraw all savings"),
      }),
      annotations: preparesAnew,
    },
    (input) => answer(() => staq.claim(input))
  );

  server.registerTool(
    "staq_stop",
    {
      title: "Stop saving",
      description:
        "Stops all automatic saving. Savings stay where they are and can still be withdrawn. Call it again as told until it says done.",
      inputSchema: readableByEveryAi({ wallet, walletCanSign: walletCanSign.optional(), sentTxHashes: sentTxHashes.optional() }),
      annotations: preparesOnly,
    },
    (input) => answer(() => staq.stop(input))
  );

  server.registerTool(
    "staq_submit",
    {
      title: "Finish a step",
      description:
        "Hand back what the wallet produced: the signature for a message, or the hashes of transactions it sent. Checks on chain what really happened.",
      inputSchema: readableByEveryAi({
        wallet,
        message: z.string().max(2_000).optional().describe("The exact message that was signed"),
        signature: z
          .string()
          .regex(/^0x[a-fA-F0-9]+$/)
          .max(20_000)
          .transform((value) => value as Hex)
          .optional()
          .describe("The wallet's signature of that message"),
        txHashes: hashes.optional().describe("Hashes of the transactions the wallet sent"),
        tradeTxHashes: hashes.optional().describe("The trades those saves were for, as given in `then`"),
      }),
      annotations: preparesOnly,
    },
    (input) => answer(() => staq.submit(input))
  );
}

async function answer(work: () => Promise<Reply>): Promise<CallToolResult> {
  const reply = await work().catch(unreachable);
  return {
    content: [{ type: "text", text: render(reply) }],
    structuredContent: { ...reply },
    ...(reply.refused ? { isError: true } : {}),
  };
}

function unreachable(error: unknown): Reply {
  console.error(JSON.stringify({ event: "tool_failed", name: (error as Error)?.name ?? "unknown" }));
  if (error instanceof ApiRefusal && error.status === 429) return refused("STAQ is busy. Nothing moved. Try again in a minute.");
  return refused("STAQ couldn't check this right now, so it returned nothing to send. No money moved. Try again in a minute.");
}
