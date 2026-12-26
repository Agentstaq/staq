import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { HUB, HUB_DEPLOY_BLOCK, SETTLED_BLOCKS, archiveList, chainHead, completeLogs, createRpc, logSources, rpcList, scanLogs, unfinishedLogs } from "../lib/chain.js";

const FILE = fileURLToPath(new URL("../lib/history.js", import.meta.url));
const STEP_SECONDS = 20;
const GIVE_UP_AFTER = 5;

async function readSaved() {
  if (process.argv.includes("--from-launch") || !existsSync(FILE)) return { hub: HUB, next: HUB_DEPLOY_BLOCK, readTo: null, logs: [] };
  return (await import("../lib/history.js")).default;
}

function save(chain) {
  const { hub, next, readTo, logs } = chain;
  writeFileSync(FILE, `export default ${JSON.stringify({ hub, next, readTo, logs }, null, 1)};\n`);
}

async function checkReceipts(rpc, logs) {
  const txs = [...new Set(logs.map((log) => log.tx))];
  const receipts = new Map();
  for (let start = 0; start < txs.length; start += 10) {
    const group = txs.slice(start, start + 10);
    (await rpc.batch(group.map((tx) => ({ method: "eth_getTransactionReceipt", params: [tx] })))).forEach((item, i) => receipts.set(group[i], item?.result));
  }
  return logs.filter((log) => {
    const receipt = receipts.get(log.tx);
    const inside = receipt?.logs?.some((entry) => parseInt(entry.logIndex, 16) === log.index);
    return !(receipt?.status === "0x1" && parseInt(receipt.blockNumber, 16) === log.block && inside);
  });
}

const rpc = createRpc(rpcList(process.env.BASE_RPC_URL));
const archive = createRpc(archiveList(process.env.BASE_RPC_URL));
const start = await readSaved();
const target = (await chainHead(rpc)).number - SETTLED_BLOCKS;
let chain = start;
let stuck = 0;
while (chain.next <= target && stuck < GIVE_UP_AFTER) {
  const before = chain.next;
  const step = await scanLogs(chain, target, { sources: logSources(process.env.BASE_RPC_URL), deadline: Date.now() + STEP_SECONDS * 1000 });
  chain = step.chain;
  stuck = chain.next === before ? stuck + 1 : 0;
  console.log(`read to block ${chain.next - 1} of ${target}, ${chain.logs.length} events${step.issues.length ? ` (${step.issues.join("; ")})` : ""}`);
}
if (chain.next <= target) {
  console.error("No RPC would finish the history, so the file was left alone.");
  process.exit(1);
}
chain = await completeLogs(rpc, archive, chain);
const known = new Set(start.logs.map((log) => log.tx));
const unproven = await checkReceipts(archive, process.argv.includes("--check-all") ? chain.logs : chain.logs.filter((log) => !known.has(log.tx)));
const unfinished = unfinishedLogs(chain);
if (unproven.length || unfinished || !chain.readTo) {
  console.error(`Not saved: ${unproven.length} events without a matching receipt, ${unfinished} without a time or calldata.`);
  process.exit(1);
}
save(chain);
console.log(`Saved ${chain.logs.length} events up to block ${chain.next - 1}. Every new event matches its receipt.`);
