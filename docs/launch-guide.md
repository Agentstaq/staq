# Launch guide

There are two launches. **The missed-save fixes go first.** The swap page and the MCP
wait for legal advice, because both offer swaps with a fee.

Follow the steps in order. Each has a check, and **if a check fails, stop there.**
What we decided and why is in [decisions-swap-and-mcp.md](decisions-swap-and-mcp.md).

# Launch 1: the missed-save fixes

**Merging is launching.** When the branch `claude/lucid-newton-8hzzqs` reaches `master`,
Railway updates the live API and Cloudflare publishes the site, with the new skill at
`agentstaq.xyz/skill`. The swap page is **not** published, and the MCP doesn't start.

## Step 1. Merge

- [ ] Open a pull request from `claude/lucid-newton-8hzzqs` to `master`.
- [ ] Wait for the automatic checks to turn green. They haven't run on this branch yet,
      because they only run on pull requests and on `master`.
- [ ] Merge, then wait a few minutes for Railway and Cloudflare.

## Step 2. Check it

```bash
curl -s https://api.agentstaq.xyz/v1/health
```

✅ It says `"status":"ok"` and shows the hub
`0xBAd52264820F196258728ddBd2B6eE9076042b5A`.

- [ ] In Railway, the newest API deployment is the one from your merge.
- [ ] `https://agentstaq.xyz/swap/` does **not** show the swap page.
- [ ] The request limit can't be dodged. This sends 61 requests in under a minute, each
      claiming a different address:

```bash
for i in $(seq 1 61); do curl -s -o /dev/null -w "%{http_code}\n" -H "x-real-ip: 9.9.9.$i" https://api.agentstaq.xyz/v1/wallets/0x0000000000000000000000000000000000000001; done | tail -1
```

✅ It prints `429`. ❌ If it prints `200`, the limit can be dodged: tell me before you go on.

- [ ] Install the new skill on your own Bankr wallet, make one small trade and check that
      it saves. This is the real test of whether the agent still forgets.

The merge also updates `agentstaq.xyz/agents` and its download. **Bankr's public list
still has the old skill** until it gets its own pull request, once your test above works.

# Launch 2: the swap page and the MCP

## Step 3. Before swaps go live

- [ ] **Get legal advice** on charging a swap fee and on offering tokenized stocks.
- [ ] **Check the fee wallet.** Fees go to the Safe
      `0xF709F05f17729e170628C6c57cC19b3D68d8a9De` on Base. Open it and make sure you
      can move USDC out. The address can't be changed without a new release.
- [ ] **Get a paid Base connection** (an "RPC URL") from a provider such as Alchemy or
      QuickNode. The free ones refuse requests when busy. Treat the URL like a password.
- [ ] **Read [Grok's terms](https://x.ai/legal/terms-of-service)** for rules about
      crypto. I couldn't open them.

**Check the paid connection.** Put your URL in place of `YOUR_RPC_URL`:

```bash
curl -s -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_simulateV1","params":[{"blockStateCalls":[{"calls":[{"to":"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913","data":"0x18160ddd"}]}]},"latest"]}' YOUR_RPC_URL
```

✅ The answer contains `"status":"0x1"`. ❌ If it says the method isn't found, choose
another provider: STAQ uses it to test every transaction.

## Step 4. Try the page with real money, on your computer

This is the most important test, because nothing is public yet. Use a wallet with
about $10 of USDC and $1 of ETH on Base.

```bash
git checkout master && git pull && pnpm install
```

```bash
pnpm --filter @staq/swap-page preview
```

Open `http://localhost:3000/swap/` in the browser that has your wallet, then:

1. Buy **$5 of ETH**, saving **10%**. The first time takes up to five approvals.
2. Press **Withdraw everything**.

✅ Check on Basescan:

| What | Expected |
|---|---|
| Fee that reached the Safe | $0.025 |
| Savings before you withdrew | $0.50 |
| Savings afterwards | $0, and the $0.50 is back in your wallet |

- [ ] Do it again with a second kind of wallet. MetaMask, Rabby, Base and Phantom are
      worth covering between you and the team. **Write down any scary warning:** real
      users will see it too.

## Step 5. Publish the page

On a new branch:

```bash
pnpm --filter @staq/swap-page publish-page
```

This copies the page into the site, with its security headers. Commit it, open a pull
request, and merge once the checks are green.

- [ ] `https://agentstaq.xyz/swap/` opens, and one more **$5 swap** works there.

The page isn't in the site menu and asks search engines to skip it, so only people with
the link will find it.

## Step 6. Start the MCP

In the same Railway project as the API:

1. **New, GitHub Repo,** then `Agentstaq/staq`. Name the service `mcp`.
2. **Settings, Config file path:** `/apps/mcp/railway.json`. **Don't skip this.**
   Without it Railway builds a second copy of the API.
3. **Variables:**

   | Name | Value |
   |---|---|
   | `BASE_RPC_PRIMARY` | Your paid URL |
   | `BASE_RPC_FALLBACK` | `https://base-rpc.publicnode.com` |
   | `STAQ_API_URL` | `https://api.agentstaq.xyz` |
   | `SWAPS` | `off` |

   Leave `PORT` alone, because Railway sets it. **Don't leave `SWAPS` out:** without it,
   swaps are on. With it off, the MCP does savings only and charges no swap fee. Change it
   to `on` once every box in step 3 is ticked.
4. **Settings, Networking, Custom Domain:** `mcp.agentstaq.xyz`. Railway shows **two**
   DNS records, a `CNAME` and a `TXT`. Add both in Cloudflare, with the proxy **off** (grey
   cloud) on the `CNAME`. Without the `TXT`, the address answers `404`.

```bash
curl -s https://mcp.agentstaq.xyz/health
```

✅ It says `{"ok":true}`.

## Step 7. Connect each AI and test it

Swap sentences only work once `SWAPS` is `on`. Until then, test the savings ones.

The AI needs its own wallet connector as well. STAQ prepares the transaction and the
wallet sends it.

| Order | AI | Address to add |
|---|---|---|
| 1 | **Claude** | `https://mcp.agentstaq.xyz/mcp` |
| 2 | **Grok** | `https://mcp.agentstaq.xyz/mcp` |
| 3 | **ChatGPT** | `https://mcp.agentstaq.xyz/chatgpt/mcp` |
| 4 | **Your own agent** | `https://mcp.agentstaq.xyz/agent/mcp` |

Where to click in each app is in the [MCP guide](../apps/mcp/README.md#connecting-an-agent).

**On Claude, Grok and your own agent, say:**

1. "How much have I saved with STAQ?"
2. "Swap $5 of USDC to ETH and save 10%."
3. "Withdraw all my STAQ savings."

✅ It shows a quote with the fee and **waits for your yes** before anything is sent. The
amounts match step 4.

⚠️ Some AI wallets refuse contracts they don't recognise. If that happens, STAQ isn't
broken, but that wallet can't be used with it yet. Write down which one.

**On ChatGPT, say:** "Swap $5 of USDC to ETH with STAQ."

✅ It says it can't do that here. ❌ If it offers to swap, turn the connector off and
tell me.

## Step 8. Open it to a few people

- [ ] Invite **20 to 50 people** first. Tell them STAQ has had no outside audit, and to
      start small.
- [ ] Once a day, look at the fees arriving in the Safe and the errors in Railway's logs.
- [ ] Say that $DOZEN often can't be traded. In our checks it was available less than
      half the time, because one stock's price was out of date.

**Before raising the $1,000 limit or advertising widely, get an audit.**

## If something goes wrong

| Problem | Do this |
|---|---|
| **Stop swaps in the MCP** | In Railway, set `SWAPS` to `off` on the `mcp` service. Saving and withdrawing keep working |
| **Take the web page down** | Cloudflare Pages, Deployments, roll back to the one before it was published |
| **The API misbehaves** | In Railway, redeploy the previous API deployment. Launch 1 doesn't change the database, so it's safe |
| **Stop the MCP completely** | Remove the `mcp` service's domain in Railway |

**None of these lock anyone out of their money.** Savings sit in the user's own
contract, which only their wallet can withdraw from, and that works even with every STAQ
server off. Savings earning interest also depend on the lending vault having cash
available at that moment.
