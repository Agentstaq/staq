import { createPublicClient, http, isAddressEqual, type Hash } from "viem";
import { base } from "viem/chains";
import { isSkip } from "@staq/core";
import { STAQ_INDEX_LAUNCHER } from "./addresses.ts";
import { readIndexLaunch } from "./indexLaunch.ts";
import { readStaqIndexPool } from "./staqIndex.ts";

const launchTx = process.argv[2] as Hash | undefined;
if (launchTx === undefined || !/^0x[0-9a-fA-F]{64}$/.test(launchTx)) {
  console.error("usage: node --experimental-strip-types src/staqIndexLaunch.read.ts <the index's launch transaction hash>");
  process.exit(2);
}

const client = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_PRIMARY ?? "https://mainnet.base.org") });

const launch = await readIndexLaunch(client, launchTx);
if (isSkip(launch)) {
  console.log(`No index launch found: ${launch.detail}`);
  process.exit(1);
}
console.log(`index     ${launch.index}`);
console.log(`launcher  ${launch.launcher}`);
console.log(`salt      ${launch.salt}`);
const byStaq = isAddressEqual(launch.launcher, STAQ_INDEX_LAUNCHER);
console.log(`launched by STAQ's wallet: ${byStaq ? "yes" : `no (STAQ's wallet is ${STAQ_INDEX_LAUNCHER})`}`);

const checked = await readStaqIndexPool(client, launch.index, launch.salt);
if (isSkip(checked)) {
  console.log(`The STAQ index check fails: ${checked.detail}`);
  process.exit(1);
}
console.log(`The STAQ index check passes. Its USDC pool: fee ${checked.key.fee}, tick spacing ${checked.key.tickSpacing}.`);
console.log("");
console.log("Set these on the API service:");
console.log(`STAQ_INDEX_ADDRESS=${launch.index}`);
console.log(`STAQ_INDEX_SALT=${launch.salt}`);
