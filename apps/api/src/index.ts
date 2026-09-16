import { Hono } from 'hono';
import { z } from 'zod';
import { evaluateRule, SavingsRule } from '@staq/core';
import type { ChainAdapter } from '@staq/chains';

const app = new Hono();

// Simple mock for rule fetching
const mockGetRule = async (wallet: string): Promise<SavingsRule> => {
  return {
    enabled: true,
    mode: 'percent',
    rateBps: 1000n, // 10%
    types: ['buy', 'sell', 'send']
  };
};

const quoteRequestSchema = z.object({
  chainId: z.number(),
  txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/),
  wallet: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  intent: z.enum(["buy", "sell", "send"]).optional(),
});

app.get('/v1/health', (c) => {
  return c.json({ status: 'ok', pinnedAddresses: { hub: "0x..." } });
});

app.post('/v1/quotes', async (c) => {
  const body = await c.req.json();
  const parsed = quoteRequestSchema.safeParse(body);
  
  if (!parsed.success) {
    return c.json({ kind: 'skip', reason: 'invalid_request', errors: parsed.error }, 400);
  }

  const { chainId, txHash, wallet, intent } = parsed.data;

  // 1. Load rule
  const rule = await mockGetRule(wallet);
  if (!rule.enabled) {
    return c.json({ kind: 'skip', reason: 'disabled' });
  }

  // 2. In a real implementation, we would inject the chainAdapter based on chainId
  // const adapter = getAdapter(chainId);
  // const tx = await adapter.verifySourceTx(wallet, txHash as `0x${string}`);
  // if ('kind' in tx && tx.kind === 'skip') return c.json(tx);

  // 3. Classify (using intent or tx flow)
  const txType = intent || "buy";

  // 4. Value
  // const valueUsdMicros = await adapter.value(tx);
  // if ('kind' in valueUsdMicros && valueUsdMicros.kind === 'skip') return c.json(valueUsdMicros);
  
  // MOCK VALUE for structure purposes ($100 = 100,000,000 micros)
  const valueUsdMicros = 100_000_000n;

  // 5. Apply rule
  const allocation = evaluateRule(rule, txType, valueUsdMicros);
  if (typeof allocation === 'object' && allocation.kind === 'skip') {
    return c.json(allocation);
  }

  // 6. Select asset & Convert
  // const asset = await selectAsset(adapter, wallet, allocation);
  // const tokenAmount = await adapter.toTokenAmount(asset, allocation);

  // 8. Emit
  // const ref = keccak256(abi.encode(chainId, txHash));

  return c.json({
    kind: 'allocate',
    token: "0xMockTokenAddress", // USDC Base
    amount: "10000000", // 10 USDC (6 decimals)
    usdValueMicros: allocation.toString(),
    ref: "0xMockRef",
    needsApproval: true
  });
});

export default app;
