import { Hono } from 'hono';
import { z } from 'zod';
import { verifyMessage } from 'viem';
import { db } from '../db';

const ruleRouter = new Hono();

const putRuleSchema = z.object({
  message: z.string(),
  signature: z.string() // 0x hex string
});

ruleRouter.put('/v1/wallets/:addr/rule', async (c) => {
    const wallet = c.req.param('addr');
    const body = await c.req.json();
    const parsed = putRuleSchema.safeParse(body);
    
    if (!parsed.success) {
        return c.json({ error: "invalid_request" }, 400);
    }
    
    const { message, signature } = parsed.data;
    
    // Security Principle: Authenticate via Signature (EIP-191/712)
    const isValid = await verifyMessage({
        address: wallet as `0x${string}`,
        message,
        signature: signature as `0x${string}`
    });
    
    if (!isValid) {
        return c.json({ error: "invalid_signature" }, 401);
    }
    
    // Parse message safely (dummy parsing for POC)
    // A real system would strictly extract rate, mode, nonce, etc.
    const rule = {
        wallet,
        version: 1,
        enabled: true,
        mode: "percent" as const,
        rate_bps: 1000n, // extracted from message
        types: ["buy", "sell", "send"],
        message,
        signature,
        created_at: new Date()
    };
    
    db.rules.set(wallet, rule);
    
    // Deterministic CREATE2 math here for Reserve (simplified for POC)
    const reserveAddress = "0xStaqReserve1234567890abcdef1234567890abc";
    
    return c.json({
        success: true,
        reserveAddress
    });
});

export default ruleRouter;
