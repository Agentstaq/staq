export type BankrWalletLookup =
  | { status: "found"; address: string }
  | { status: "not_found" | "error" };

export async function lookupBankrWallet(username: string): Promise<BankrWalletLookup> {
  const url = new URL("https://api.bankr.bot/addresses/resolve");
  url.searchParams.set("value", username.replace(/^@/, ""));
  url.searchParams.set("type", "twitter");
  url.searchParams.set("chain", "base");
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return { status: "error" };
    const body = (await response.json()) as { resolved?: unknown; address?: unknown };
    if (body.resolved !== true) return { status: "not_found" };
    if (typeof body.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) {
      return { status: "error" };
    }
    return { status: "found", address: body.address };
  } catch {
    return { status: "error" };
  }
}
