import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  erc20Abi,
  http,
  keccak256,
  pad,
  parseAbi,
  parseEventLogs,
  toHex,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { base } from "viem/chains";
import { checkStaqIndex, encodeIndexBuyCall, isRefusal, isSkip } from "@staq/core";
import { BANKR_INDEX, STAQ_INDEX_LAUNCHER, TOKENS } from "./addresses.ts";
import { readIndexLaunch } from "./indexLaunch.ts";
import { encodeIndexBuy, minimumIndexOut, quoteIndexBuy } from "./indexRouter.ts";
import { readIndexReading, readStaqIndexPool, STAQ_INDEX_ANCHORS } from "./staqIndex.ts";

const FORK_RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8547";
const MAG7: Address = "0x4A2F6e708868d503fd6401c24Dd13Bb44136591f";
const MAG7_LAUNCHER: Address = "0xF76210dB42f16D422cea31945F1E82b8fF350ABb";
const MAG7_SALT: Hex = "0x01a4ad621911ca1c49dadae9d77ec1fe5fd0eada3671ebad0aa27b75fdaf4e34";
const FEE_SPLITTER: Address = "0x9a926c8435074B18D14EC8c11C3912681a112d99";
const FORK_SALT: Hex = keccak256(toHex("STAQ index fork launch"));
const RESERVE: Address = "0xE03b26B45C42730D11a947784271085F351b6326";
const USDC = TOKENS.USDC.address;
const USDC_BALANCE_SLOT = 9n;
const DEAD_MINT = 2_100_453n;
const FIRST_BUY = 111_000_000n;
const SPEND = 5_000_000n;

const MAG7_BASKET = {
  components: [
    "0xb200000000000000000000C2e324d24d7eEcd1fb",
    "0xb20000000000000000000078ee7ce2fE4908108C",
    "0xB200000000000000000000Ab99cFa739E253872B",
    "0xb2000000000000000000002D0BA3164cc74f58B7",
    "0xb200000000000000000000d9192b6B456483C2E8",
    "0xb2000000000000000000008bC8786B856E61707C",
    "0xb2000000000000000000001e800a7f5189430cD0",
  ] as Address[],
  weightsBps: [2195, 1984, 1738, 1533, 1237, 688, 625],
};

const factoryAbi = parseAbi([
  "struct ModeConfig { uint8 mode; uint8 rule; uint16 driftBps; }",
  "struct CreateParams { string name; string symbol; address[] components; uint16[] weightsBps; ModeConfig rebalance; address rebalancer; address feeRecipient; address payToken; uint256 deadMintAmount; uint256 creatorBuyAmount; uint256 creatorBuyMinShares; bytes32 salt; uint16 feeBps; uint16 holderShareBps; }",
  "function createIndex(CreateParams p) returns (address vault)",
  "function predictVault(address creator, bytes32 salt) view returns (address)",
  "event IndexCreated(address indexed vault, address indexed creator, string name, string symbol, address[] components, uint16[] weightsBps, bytes32 stablePoolId, bytes32 wethPoolId, (uint16,uint16) fees, uint16 creatorShareBps, (uint8,uint8,uint16) rebalance, bool passRequired, bool stockBearing, uint256 deadShares, uint256 creatorShares)",
]);
const feeSplitterAbi = parseAbi(["function setCreatorRecipient(address vault, address newRecipient)"]);

const transport = http(FORK_RPC, { timeout: 120_000 });
const chain = createPublicClient({ chain: base, transport });
const anvil = createTestClient({ chain: base, transport, mode: "anvil" });

const results: string[] = [];
let failed = false;
function check(label: string, ok: boolean, detail: string) {
  results.push(`${ok ? "ok  " : "FAIL"} ${label}: ${detail}`);
  if (!ok) failed = true;
}

const nextBlockOneSecondLater = async () =>
  anvil.setNextBlockTimestamp({ timestamp: (await chain.getBlock()).timestamp + 1n });

async function sendAs(from: Address, send: (signer: ReturnType<typeof createWalletClient>) => Promise<Hash>) {
  await anvil.impersonateAccount({ address: from });
  await anvil.setBalance({ address: from, value: 10n ** 18n });
  await nextBlockOneSecondLater();
  try {
    const hash = await send(createWalletClient({ chain: base, transport, account: from }));
    return await chain.waitForTransactionReceipt({ hash, timeout: 900_000 });
  } finally {
    await anvil.stopImpersonatingAccount({ address: from });
  }
}

const mag7Own = await readIndexReading(chain, MAG7, MAG7_SALT, MAG7_LAUNCHER);
check(
  "Bankr's factory proves who launched MAG7, from its launch salt",
  !isSkip(mag7Own) && mag7Own.launchedAt === MAG7,
  isSkip(mag7Own) ? (mag7Own.detail ?? "") : `predictVault(its launcher, its salt) = ${mag7Own.launchedAt}`
);

const mag7AsStaqs = await readStaqIndexPool(chain, MAG7, MAG7_SALT);
check("MAG7 is not STAQ's index", isSkip(mag7AsStaqs), isSkip(mag7AsStaqs) ? (mag7AsStaqs.detail ?? "") : "passed");

const handover = await sendAs(MAG7_LAUNCHER, (signer) =>
  signer.writeContract({
    address: FEE_SPLITTER,
    abi: feeSplitterAbi,
    functionName: "setCreatorRecipient",
    args: [MAG7, STAQ_INDEX_LAUNCHER],
    account: MAG7_LAUNCHER,
    chain: base,
  })
);
const afterHandover = await readStaqIndexPool(chain, MAG7, MAG7_SALT);
check(
  "handing MAG7's fees to STAQ's wallet does not make it STAQ's index",
  handover.status === "success" && isSkip(afterHandover),
  `handover ${handover.status}; ${isSkip(afterHandover) ? afterHandover.detail : "passed"}`
);

await anvil.setStorageAt({
  address: USDC,
  index: keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [STAQ_INDEX_LAUNCHER, USDC_BALANCE_SLOT])),
  value: pad(toHex(1_000_000_000n)),
});
await sendAs(STAQ_INDEX_LAUNCHER, (signer) =>
  signer.writeContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "approve",
    args: [BANKR_INDEX.factory, DEAD_MINT + FIRST_BUY],
    account: STAQ_INDEX_LAUNCHER,
    chain: base,
  })
);
const expected = await chain.readContract({
  address: BANKR_INDEX.factory,
  abi: factoryAbi,
  functionName: "predictVault",
  args: [STAQ_INDEX_LAUNCHER, FORK_SALT],
});
const launch = await sendAs(STAQ_INDEX_LAUNCHER, (signer) =>
  signer.writeContract({
    address: BANKR_INDEX.factory,
    abi: factoryAbi,
    functionName: "createIndex",
    args: [
      {
        name: "STAQ fork test",
        symbol: "STAQFORK",
        components: MAG7_BASKET.components,
        weightsBps: MAG7_BASKET.weightsBps,
        rebalance: { mode: 2, rule: 1, driftBps: 0 },
        rebalancer: "0x0000000000000000000000000000000000000000",
        feeRecipient: "0x0000000000000000000000000000000000000000",
        payToken: USDC,
        deadMintAmount: DEAD_MINT,
        creatorBuyAmount: FIRST_BUY,
        creatorBuyMinShares: 1n,
        salt: FORK_SALT,
        feeBps: 50,
        holderShareBps: 2000,
      },
    ],
    account: STAQ_INDEX_LAUNCHER,
    chain: base,
    gas: 15_000_000n,
  })
);
const [created] = parseEventLogs({ abi: factoryAbi, eventName: "IndexCreated", logs: launch.logs });
const index = created?.args.vault;
check(
  "STAQ's wallet launches an index where predictVault said, and the factory logs STAQ's wallet as its creator",
  launch.status === "success" && index === expected && created?.args.creator === STAQ_INDEX_LAUNCHER,
  `${launch.status}, index ${index}, creator ${created?.args.creator}`
);

const found = await readIndexLaunch(chain, launch.transactionHash);
check(
  "the launch-day reader finds the index, STAQ's wallet and the salt from the launch transaction",
  !isSkip(found) && found.index === index && found.launcher === STAQ_INDEX_LAUNCHER && found.salt === FORK_SALT,
  isSkip(found) ? (found.detail ?? "") : `${found.index}, ${found.launcher}, ${found.salt}`
);

if (index !== undefined) {
  const passing = await readStaqIndexPool(chain, index, FORK_SALT);
  check(
    "the index STAQ's wallet launched passes, and gives its USDC pool",
    !isSkip(passing) && passing.key.hooks === BANKR_INDEX.hook,
    isSkip(passing) ? (passing.detail ?? "") : `fee ${passing.key.fee}, tick spacing ${passing.key.tickSpacing}`
  );

  const wrongSalt = await readStaqIndexPool(chain, index, MAG7_SALT);
  check("the same index with any other salt fails", isSkip(wrongSalt), isSkip(wrongSalt) ? (wrongSalt.detail ?? "") : "passed");

  if (!isSkip(passing)) {
    await nextBlockOneSecondLater();
    await anvil.mine({ blocks: 1 });
    const quoted = await quoteIndexBuy(chain, passing, SPEND);
    check("Bankr quotes a $5 buy through that pool", !isSkip(quoted), isSkip(quoted) ? (quoted.detail ?? "") : `${quoted.amountOut} shares`);

    const reading = await readIndexReading(chain, index, FORK_SALT);
    const agentPool = isSkip(reading) ? reading : checkStaqIndex(reading, STAQ_INDEX_ANCHORS);
    if (!isSkip(quoted) && !isSkip(agentPool) && !isRefusal(agentPool)) {
      const minAmountOut = minimumIndexOut(quoted.amountOut);
      const deadline = (await chain.getBlock()).timestamp + 900n;
      const api = encodeIndexBuy({ pool: passing, amountIn: SPEND, minAmountOut, recipient: RESERVE, deadline });
      const agent = encodeIndexBuyCall({ usdc: USDC, pool: agentPool, amountIn: SPEND, minAmountOut, recipient: RESERVE, deadline });
      check("the call the agent rebuilds from the chain is the API's, byte for byte", api.data.toLowerCase() === agent, `${(agent.length - 10) / 64} words`);
    } else {
      check("the agent's own reading passes too", false, JSON.stringify(agentPool));
    }
  }
}

console.log(results.join("\n"));
process.exit(failed ? 1 : 0);
