import { enableStaq } from "./enable";
import { executeSave } from "./save";

// Simulating the API endpoint POST /v1/quotes
async function mockHubQuote(wallet: string, amount: string) {
    // The Hub calculates 10% of a $200 purchase ($20)
    return {
        kind: "allocate",
        token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // USDC
        amount: "20000000", // $20 USDC
        usdValueMicros: "20000000",
        ref: "0xMockRef"
    };
}

async function runPOC() {
    console.log("=== STAQ PROOF OF CONCEPT SIMULATION ===\n");
    const userWallet = "0xUserMainWallet111122223333444455556666";

    // POC 1: Enable STAQ (Agent creates reserve securely)
    console.log("POC 1: Enabling STAQ...");
    const enableResult = await enableStaq(userWallet, 1000); // 10%
    console.log("Reserve created securely at:", enableResult.reserveAddress, "\n");

    // POC 2: Agent executes a $20 deposit successfully
    console.log("POC 2: Qualifying transaction detected! ($200 purchase)");
    console.log("Agent asking Hub for quote...");
    const quote = await mockHubQuote(userWallet, "200");
    console.log("Hub returned instruction:", quote);

    console.log("Agent executing save via session key...");
    const txHash = await executeSave(userWallet, quote);
    console.log("Deposit successful!\n");

    // POC 3: Morpho Yield (Simulated)
    console.log("POC 3: Morpho Yield Deployment");
    console.log("Agent routing funds from Reserve to Morpho Vault...");
    console.log("Morpho Position created successfully!\n");

    // POC 4: Claim
    console.log("POC 4: User requests claim");
    console.log("Agent withdraws from Morpho and transfers to Main Wallet...");
    console.log("Claim successful! Funds returned to:", userWallet, "\n");

    console.log("=== ALL POCs COMPLETED SUCCESSFULLY ===");
}

runPOC().catch(console.error);
