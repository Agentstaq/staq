import {
  decodeAbiParameters,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  toFunctionSelector,
  type Address,
  type Hash,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";
import { skip, type Skip } from "@staq/core";
import { BANKR_INDEX } from "./addresses.ts";
import { bankrIndexFactoryAbi } from "./staqIndex.ts";

export interface IndexLaunchClient {
  getTransaction(args: { hash: Hash }): Promise<{ readonly input: Hex }>;
  getTransactionReceipt(args: { hash: Hash }): Promise<{ readonly logs: Log[] }>;
  readContract: PublicClient["readContract"];
}

export const bankrIndexLaunchAbi = parseAbi([
  "struct ModeConfig { uint8 mode; uint8 rule; uint16 driftBps; }",
  "struct CreateParams { string name; string symbol; address[] components; uint16[] weightsBps; ModeConfig rebalance; address rebalancer; address feeRecipient; address payToken; uint256 deadMintAmount; uint256 creatorBuyAmount; uint256 creatorBuyMinShares; bytes32 salt; uint16 feeBps; uint16 holderShareBps; }",
  "function createIndex(CreateParams p) returns (address vault)",
  "event IndexCreated(address indexed vault, address indexed creator, string name, string symbol, address[] components, uint16[] weightsBps, bytes32 stablePoolId, bytes32 wethPoolId, (uint16,uint16) fees, uint16 creatorShareBps, (uint8,uint8,uint16) rebalance, bool passRequired, bool stockBearing, uint256 deadShares, uint256 creatorShares)",
]);

const createIndexFunction = bankrIndexLaunchAbi.find(
  (item) => item.type === "function" && item.name === "createIndex"
) as Extract<(typeof bankrIndexLaunchAbi)[number], { type: "function"; name: "createIndex" }>;

export const CREATE_INDEX_SELECTOR = toFunctionSelector(createIndexFunction);

export interface IndexLaunch {
  readonly index: Address;
  readonly launcher: Address;
  readonly salt: Hex;
}

export function launchSaltsIn(input: Hex): Hex[] {
  const hex = input.toLowerCase();
  const selector = CREATE_INDEX_SELECTOR.slice(2);
  const salts: Hex[] = [];
  for (let at = hex.indexOf(selector, 2); at !== -1; at = hex.indexOf(selector, at + 1)) {
    if (at % 2 !== 0) continue;
    try {
      const [params] = decodeAbiParameters(createIndexFunction.inputs, `0x${hex.slice(at + selector.length)}`);
      salts.push(params.salt);
    } catch {
      continue;
    }
  }
  return salts;
}

export async function readIndexLaunch(client: IndexLaunchClient, launchTx: Hash): Promise<IndexLaunch | Skip> {
  const [receipt, tx] = await Promise.all([
    client.getTransactionReceipt({ hash: launchTx }),
    client.getTransaction({ hash: launchTx }),
  ]);
  const created = parseEventLogs({ abi: bankrIndexLaunchAbi, eventName: "IndexCreated", logs: receipt.logs }).find((log) =>
    isAddressEqual(log.address, BANKR_INDEX.factory)
  );
  if (created === undefined) return skip("unpriceable", "this transaction launched no index from Bankr's factory");
  const { vault: index, creator: launcher } = created.args;
  for (const salt of launchSaltsIn(tx.input)) {
    const launchedAt = await client.readContract({
      address: BANKR_INDEX.factory,
      abi: bankrIndexFactoryAbi,
      functionName: "predictVault",
      args: [launcher, salt],
    });
    if (isAddressEqual(launchedAt, index)) return { index, launcher, salt };
  }
  return skip("unpriceable", "no salt in this transaction puts the launcher's index at the launched address");
}
