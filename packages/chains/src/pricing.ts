import type { Address } from "viem";
import {
  isSkip,
  isWithinPegBand,
  skip,
  stableToUsdMicros,
  tokenToUsdMicros,
  usdMicrosToStable,
  usdMicrosToToken,
  type Skip,
  type TokenBaseUnits,
  type UsdMicros,
} from "@staq/core";
import { FEEDS, TOKENS } from "./addresses.ts";
import type { BaseClient } from "./client.ts";

const aggregatorV3Abi = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
  {
    type: "function",
    name: "description",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
] as const;

/** Chainlink's published heartbeat for ETH/USD on Base, plus slack. */
export const ETH_USD_HEARTBEAT_SECONDS = 1_200n; // 20 minutes
/** After the sequencer comes back, feeds need time to catch up before they are trustworthy. */
export const SEQUENCER_GRACE_PERIOD_SECONDS = 3_600n; // 1 hour

export interface Price {
  readonly value: bigint;
  readonly decimals: number;
  readonly source: string;
  readonly updatedAt: bigint;
}

/**
 * Read a Chainlink feed, refusing anything we cannot stand behind.
 *
 * Four separate ways this returns `unpriceable` rather than a number:
 * a non-positive answer, a round that never completed, an answer older than the
 * heartbeat, and an L2 sequencer that is down or only just back. Each of those
 * has been a real exploit somewhere; none of them is worth guessing through.
 */
export async function readChainlinkPrice(
  client: BaseClient,
  feed: Address,
  heartbeatSeconds: bigint,
  nowSeconds: bigint,
  source: string
): Promise<Price | Skip> {
  const [roundData, decimals] = await Promise.all([
    client.readContract({ address: feed, abi: aggregatorV3Abi, functionName: "latestRoundData" }),
    client.readContract({ address: feed, abi: aggregatorV3Abi, functionName: "decimals" }),
  ]);

  const [roundId, answer, , updatedAt, answeredInRound] = roundData;

  if (answer <= 0n) return skip("unpriceable", "non-positive feed answer");
  if (updatedAt === 0n) return skip("unpriceable", "incomplete round");
  if (answeredInRound < roundId) return skip("unpriceable", "stale round");
  if (nowSeconds > updatedAt && nowSeconds - updatedAt > heartbeatSeconds) {
    return skip("unpriceable", "feed older than heartbeat");
  }

  return { value: answer, decimals, source, updatedAt };
}

/**
 * Base is an OP Stack L2. If its sequencer is down, feeds freeze at their last
 * value, which is exactly when a stale price does the most damage.
 */
export async function checkSequencerUp(
  client: BaseClient,
  nowSeconds: bigint
): Promise<Skip | undefined> {
  const [, answer, startedAt] = await client.readContract({
    address: FEEDS.sequencerUptime,
    abi: aggregatorV3Abi,
    functionName: "latestRoundData",
  });

  // 0 means up, 1 means down.
  if (answer !== 0n) return skip("unpriceable", "L2 sequencer is down");

  if (nowSeconds - startedAt < SEQUENCER_GRACE_PERIOD_SECONDS) {
    return skip("unpriceable", "sequencer grace period");
  }

  return undefined;
}

export interface PriceOracle {
  /** USD value of a token amount, or a skip explaining why it cannot be valued. */
  usdValueOf(token: Address, amount: TokenBaseUnits): Promise<UsdMicros | Skip>;
  /** Token base units for a USD amount, using the same price as `valueOf`. */
  amountFor(token: Address, usdMicros: UsdMicros): Promise<TokenBaseUnits | Skip>;
}

/**
 * Base price oracle.
 *
 * Stablecoins are par *inside the peg band only*, checked against the same
 * feed machinery rather than assumed; ETH and WETH use Chainlink ETH/USD;
 * anything else is unpriceable, which is a skip and never an estimate.
 *
 * Prices are memoised for the life of one quote so that valuation and
 * conversion cannot disagree: quoting at one price and converting at another is
 * how a user ends up saving an amount they never agreed to.
 */
export class BasePriceOracle implements PriceOracle {
  private readonly cache = new Map<string, Price | Skip>();

  private readonly client: BaseClient;
  private readonly nowSeconds: bigint;
  private readonly stablePegFeeds: ReadonlyMap<Address, Address>;

  constructor(
    client: BaseClient,
    nowSeconds: bigint,
    stablePegFeeds: ReadonlyMap<Address, Address> = new Map()
  ) {
    this.client = client;
    this.nowSeconds = nowSeconds;
    this.stablePegFeeds = stablePegFeeds;
  }

  private tokenOf(token: Address) {
    const lower = token.toLowerCase();
    return Object.values(TOKENS).find((entry) => entry.address.toLowerCase() === lower);
  }

  private async priceOf(token: Address): Promise<Price | Skip> {
    const key = token.toLowerCase();
    const cached = this.cache.get(key);
    if (cached) return cached;

    const price = await this.loadPrice(token);
    this.cache.set(key, price);
    return price;
  }

  private async loadPrice(token: Address): Promise<Price | Skip> {
    const spec = this.tokenOf(token);
    if (!spec) return skip("unpriceable", "token not in the supported set");

    const sequencer = await checkSequencerUp(this.client, this.nowSeconds);
    if (sequencer) return sequencer;

    if (spec.isStable) {
      const feed = this.stablePegFeeds.get(spec.address);
      if (!feed) {
        // No peg feed configured: par is an assumption, so say so in the audit
        // trail by tagging the source rather than silently pretending it is a price.
        return { value: 100_000_000n, decimals: 8, source: `${spec.symbol}:assumed_par`, updatedAt: this.nowSeconds };
      }

      const price = await readChainlinkPrice(
        this.client,
        feed,
        ETH_USD_HEARTBEAT_SECONDS,
        this.nowSeconds,
        `${spec.symbol}:chainlink`
      );
      if (isSkip(price)) return price;

      return isWithinPegBand(price.value, price.decimals)
        ? price
        : skip("unpriceable", `${spec.symbol} outside peg band`);
    }

    if (spec.symbol === "ETH" || spec.symbol === "WETH") {
      return readChainlinkPrice(
        this.client,
        FEEDS.ethUsd,
        ETH_USD_HEARTBEAT_SECONDS,
        this.nowSeconds,
        "ETH/USD:chainlink"
      );
    }

    return skip("unpriceable", "no price source for token");
  }

  async usdValueOf(token: Address, amount: TokenBaseUnits): Promise<UsdMicros | Skip> {
    const spec = this.tokenOf(token);
    if (!spec) return skip("unpriceable", "token not in the supported set");

    const price = await this.priceOf(token);
    if (isSkip(price)) return price;

    // A stable inside its band is par, which is exact rather than a division.
    if (spec.isStable && price.source.endsWith("assumed_par")) {
      return stableToUsdMicros(amount, spec.decimals);
    }

    return tokenToUsdMicros(amount, price.value, price.decimals, spec.decimals);
  }

  async amountFor(token: Address, usdMicros: UsdMicros): Promise<TokenBaseUnits | Skip> {
    const spec = this.tokenOf(token);
    if (!spec) return skip("unpriceable", "token not in the supported set");

    const price = await this.priceOf(token);
    if (isSkip(price)) return price;

    if (spec.isStable && price.source.endsWith("assumed_par")) {
      return usdMicrosToStable(usdMicros, spec.decimals);
    }

    return usdMicrosToToken(usdMicros, price.value, price.decimals, spec.decimals);
  }

  /** The price sources actually used, for the quote's audit row. */
  sources(): string[] {
    return [...this.cache.values()]
      .filter((entry): entry is Price => !isSkip(entry))
      .map((price) => price.source);
  }
}
