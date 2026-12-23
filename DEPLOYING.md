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

### Verify on Blockscout as well, not just Basescan

**`--verify` covers Basescan only, and that is not enough to ship.** Bankr's
transaction security scanner reads **Blockscout**, which is a separate index with
its own verification records. A contract verified on Basescan and not on Blockscout
is refused with `unverified_contract`, so **every Bankr agent is blocked from
approving or calling it**. This is not cosmetic: it stopped reserve deployment dead
on 2026-09-20, and nothing about it is visible from Basescan, where everything
looked finished.

So after deploying, verify all four again against Blockscout:

```bash
V="--verifier blockscout --verifier-url https://base.blockscout.com/api/ \
   --skip-is-verified-check --retries 8 --delay 30 --watch"

forge verify-contract $HUB src/StaqHub.sol:StaqHub $V \
  --constructor-args "$(cast abi-encode 'constructor(address,uint256)' $IMPL 2000000000000000)"

forge verify-contract $FEE_CONFIG src/v2/StaqFeeConfig.sol:StaqFeeConfig $V \
  --constructor-args "$(cast abi-encode 'constructor(uint16,address)' 1000 $FEE_RECIPIENT)"

forge verify-contract $REGISTRY src/StaqVaultRegistry.sol:StaqVaultRegistry $V \
  --constructor-args "$(cast abi-encode 'constructor(address[])' "[$VAULT]")"

forge verify-contract $IMPL src/v2/StaqReserveV2.sol:StaqReserveV2 $V \
  --constructor-args "$(cast abi-encode 'constructor(address,address,address)' $OPERATOR $REGISTRY $FEE_CONFIG)"
```

**With a Blockscout API key, skip forge entirely.** Neither `--verifier-api-key`
nor appending `?apikey=` to the verifier URL got past the rate limit, so the key
was not reaching Blockscout in a form it recognised. The v2 endpoint accepts it as
a bearer token and went through on the first attempt:

```bash
forge verify-contract $IMPL src/v2/StaqReserveV2.sol:StaqReserveV2 \
  --show-standard-json-input > stdjson.json

curl -X POST \
  "https://base.blockscout.com/api/v2/smart-contracts/$IMPL/verification/via/standard-input" \
  -H "Authorization: Bearer $BLOCKSCOUT_API_KEY" \
  -F "compiler_version=v0.8.28+commit.7893614a" \
  -F "license_type=mit" \
  -F "autodetect_constructor_args=false" \
  -F "constructor_args=$ARGS_WITHOUT_0x" \
  -F "files[0]=@stdjson.json;type=application/json"
# -> {"message":"Smart-contract verification started"}
```

`constructor_args` here is the ABI encoding **without** the `0x` prefix. Get a free
key at dev.blockscout.com.

**Check status on `api/v2/addresses/{address}`, not `api/v2/smart-contracts/{address}`.**
The latter omits `is_verified` for some contracts, so polling it reports a verified
contract as unverified indefinitely. That cost real time here: two watchers sat
waiting on a field that was never going to appear.

```bash
curl -s https://base.blockscout.com/api/v2/addresses/$IMPL | jq .is_verified
```

Three more things learned doing this the hard way:

- **Read the constructor arguments off chain** rather than from the deploy script,
  with `feeBps()`, `feeRecipient()`, `vaults(0)`, `operator()`, `vaultRegistry()`,
  `feeConfig()`, `reserveImpl()` and `minGasBuffer()`. A script that has since been
  edited will produce args that do not match the bytecode, and verification fails
  with nothing useful to say about why.
- **Blockscout rate-limits hard.** Four submissions in a minute got throttled for
  well over ten minutes. `--skip-is-verified-check` matters because forge otherwise
  pre-checks whether the contract is already verified, and it is that read which
  gets throttled first, so the submission never happens.
- **`BASESCAN_API_KEY` must still be set** even for a Blockscout run, because forge
  resolves the `[etherscan]` block in `foundry.toml` regardless of `--verifier`.

Confirm with the read API, which is not throttled:

```bash
curl -s https://base.blockscout.com/api/v2/smart-contracts/$HUB | jq .is_verified
```

**A reserve is a clone**, made with `Clones.cloneDeterministicWithImmutableArgs`, so
each user's reserve has its own minimal-proxy bytecode rather than the
implementation's. Verifying the implementation is what lets Blockscout resolve the
proxy; whether a given scanner accepts that is worth testing before a demo rather
than during one.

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
RATE_LIMIT_PER_IP_PER_MINUTE=600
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

### MCP

A second Railway service from the same repository, with its config file path set to
`/apps/mcp/railway.json`. Without that it builds the API. The steps and checks are in
[docs/launch-guide.md](docs/launch-guide.md).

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
