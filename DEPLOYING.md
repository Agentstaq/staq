# Deploying STAQ

Three pieces deploy separately: the contracts, the API, and the site. They have
to go in that order, because each one needs an address or a URL from the one
before it.

```
1. Contracts   ->  gives you STAQ_HUB_ADDRESS
2. API         ->  needs that address; gives you api.agentstaq.xyz
3. Skill       ->  needs both; pinned into SKILL.md
```

The site is already automated: pushing to `master` deploys it (see
`apps/frontend/README.md`).

---

## 1. Contracts

### What you need

- A deployer key with testnet ETH on Base Sepolia, or real ETH on Base mainnet.
  Deployment is three contracts, so a few dollars is plenty.
- A decision on two constructor arguments that **can never be changed
  afterwards**:

| Argument | What it is | Consequence of getting it wrong |
|---|---|---|
| `STAQ_OPERATOR` | the address allowed to move reserve funds into a vault | a wrong address means yield never works; it can never withdraw, so it cannot steal |
| `STAQ_VAULTS` | the Morpho vault allowlist | a wrong or hostile vault address here is the one input that could actually lose user funds |

Verify every vault address against Morpho's own deployment before this step, not
after. `StaqVaultRegistry` is ownerless by design: there is no function to add,
remove or replace a vault later. Changing the set means deploying again.

### Deploy

```bash
cd contracts

export STAQ_OPERATOR=0x...          # the Dynamic operator wallet
export STAQ_VAULTS=0x...            # comma-separated, verified Morpho vaults
export STAQ_MIN_GAS_BUFFER=2000000000000000   # 0.002 ETH, optional

forge script script/Deploy.s.sol:Deploy \
  --rpc-url https://sepolia.base.org \
  --private-key $DEPLOYER_KEY \
  --broadcast --verify
```

It prints the registry, the reserve implementation and the hub. **Keep the hub
address**: it is `STAQ_HUB_ADDRESS` for the API and the pinned value in the
skill.

### Check before moving on

```bash
# The reserve derivation works and is stable
cast call $HUB "reserveOf(address)(address)" 0xSOMEWALLET --rpc-url https://sepolia.base.org

# The registry contains what you intended, and nothing else
cast call $REGISTRY "vaultCount()(uint256)" --rpc-url https://sepolia.base.org
cast call $REGISTRY "vaults(uint256)(address)" 0 --rpc-url https://sepolia.base.org

# The implementation points at the operator you meant
cast call $IMPL "operator()(address)" --rpc-url https://sepolia.base.org
```

---

## 2. API on Railway

The repository root has a `Dockerfile` and `railway.json`, so Railway builds
from the Dockerfile rather than guessing how a pnpm workspace starts.

### Create it

1. **railway.app** → New Project → Deploy from GitHub repo → `Agentstaq/staq`.
2. Add a **PostgreSQL** database to the same project. Railway does **not**
   inject `DATABASE_URL` into the API service automatically: Postgres exposes
   it on itself, and the API has to reference it. Set
   `DATABASE_URL=${{Postgres.DATABASE_URL}}` on the API service. Use that, not
   `DATABASE_PUBLIC_URL`, so the connection stays on the private network
   instead of routing out over the internet and billing egress per query.
3. Set the remaining variables under the service's Variables tab:

```
NODE_ENV=production
BASE_RPC_PRIMARY=<your Base RPC>
BASE_RPC_FALLBACK=<a different provider>
STAQ_HUB_ADDRESS=<from step 1>
RESERVE_CUSTODY=delegated
MAX_PER_TX_USD=1000
MAX_PER_DAY_USD=5000
MIN_GAS_BUFFER_WEI=2000000000000000
RATE_LIMIT_PER_MINUTE=60
```

Leave `PORT` alone: Railway sets it and the service reads it.

Use two **different RPC providers**. Pointing both at the same endpoint gives
the appearance of redundancy with none of the substance.

Do not set `DYNAMIC_*` until the operator wallet exists. Without them the
service runs read-only, which is the right default for something that does not
need to sign yet.

### Verify

Migrations run at boot, so the schema creates itself on first start.

```bash
curl -s https://<service>.up.railway.app/v1/health | jq
```

Check three things in that response:

- `status` is `ok`, meaning the pinned token and feed addresses were confirmed
  against the chain at boot
- `hubAddress` is the hub you deployed, not `null`
- `custodyModel` is what you intended

If `hubAddress` is null the service will still answer, and every quote will
refuse to allocate. That failure is quiet from the outside, which is exactly why
health reports it.

### Custom domain

Railway service → Settings → Networking → Custom Domain → `api.agentstaq.xyz`.
It gives you a CNAME target; add it in Cloudflare DNS with the proxy **off**
(grey cloud) for the first request, so a TLS problem is not hidden behind
Cloudflare's own certificate.

---

## 3. Skill

Once the API answers on its real domain:

1. Put the hub address into the pinned table in `skill/staq/SKILL.md`.
2. Confirm `/v1/health` reports the same address. A pinned value that disagrees
   with the running service is the thing that check exists to catch.
3. Remove the "Not yet live" warning.
4. Follow `skill/SUBMITTING.md`.

---

## Rollback

- **Site:** Cloudflare Pages → Deployments → Rollback.
- **API:** Railway keeps previous deployments; redeploy an earlier one.
- **Contracts:** there is no rollback. They are immutable and ownerless on
  purpose. A mistake means deploying a new set and moving the pinned addresses,
  while every existing reserve keeps working and stays claimable by its owner.

That asymmetry is the reason the contract step has the longest checklist.
