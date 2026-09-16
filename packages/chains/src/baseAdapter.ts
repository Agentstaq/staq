import { Address, Hash, VerifiedTx, Asset, ChainAdapter, SkipResult } from "./index";
import { UsdMicros, TokenBaseUnits } from "@staq/core";

export class MockBaseAdapter implements ChainAdapter {
    readonly chainId = 8453;
    readonly assets: readonly Asset[] = [
        { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", decimals: 6 },
        { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 }
    ];

    async verifySourceTx(wallet: Address, txHash: Hash): Promise<VerifiedTx | SkipResult> {
        // In reality, this uses viem's publicClient.getTransactionReceipt
        return {
            txHash,
            sender: wallet,
            chainId: this.chainId,
            blockNumber: 12345678n,
            success: true,
            isCrossChain: false,
            value: 1000n
        };
    }

    async value(tx: VerifiedTx): Promise<UsdMicros | SkipResult> {
        // Mocking an oracle
        return 200_000_000n; // $200
    }

    async balances(wallet: Address): Promise<Map<Address, bigint>> {
        const map = new Map<Address, bigint>();
        map.set(this.assets[0].address, 1000_000000n); // 1000 USDC
        return map;
    }

    async toTokenAmount(asset: Asset, usd: UsdMicros): Promise<TokenBaseUnits | SkipResult> {
        if (asset.symbol === "USDC") {
            return usd; // 1:1 mapping for stable (both 6 decimals)
        }
        return 0n;
    }

    reserveOf(wallet: Address): Address {
        // Deterministic CREATE2 math here (simplified for mock)
        return "0xMockReserve000000000000000000000000000";
    }

    isStaqTx(tx: VerifiedTx): boolean {
        return false;
    }
}
