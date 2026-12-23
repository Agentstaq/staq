import { serve } from "@hono/node-server";
import { HttpStaqApi } from "./api.ts";
import { createApp } from "./app.ts";
import { BaseChain } from "./chain.ts";
import { loadConfig } from "./config.ts";
import { Staq } from "./staq.ts";

const config = loadConfig();
const chain = new BaseChain(config.rpcUrls);
const app = createApp({
  staqFor: (callerIp) => new Staq(chain, new HttpStaqApi(config.apiUrl, callerIp === undefined ? {} : { [config.clientIpHeader]: callerIp })),
  rateLimitPerIpPerMinute: config.rateLimitPerIpPerMinute,
  clientIpHeader: config.clientIpHeader,
  swaps: config.swaps,
});

serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, (info) => {
  console.log(JSON.stringify({ event: "listening", port: info.port }));
});
