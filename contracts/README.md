# STAQ contracts

The contracts implement a deterministic, user-owned reserve on Base. The main
deployment is ownerless and source-verified; its addresses and the protocol's
trust model are in the [repository README](../README.md).

| Contract | Role |
|---|---|
| `StaqHub` | Derives each wallet's reserve and allocates a token into it. A `ref` can be used once only. |
| `StaqReserveV2` | The per-user reserve. Only its derived owner can claim; the operator can move funds only between the reserve and the registry's fixed vaults. |
| `StaqVaultRegistry` | Immutable vault allowlist. |
| `StaqFeeConfig` | Immutable 10% fee on vault gains, never on principal. |

Architecture decisions for these contracts live in [the ADRs](../docs/adr/README.md), rather than in source comments.

## Commands

Run these from this directory. Foundry is required; see the [Foundry book](https://book.getfoundry.sh/) for installation.

### Build

```shell
$ forge build
```

### Test

```shell
$ forge test
```

### Format

```shell
$ forge fmt
```

### Gas Snapshots

```shell
$ forge snapshot
```

### Anvil

```shell
$ anvil
```

### Base fork tests

The fork tests need a Base RPC URL:

```shell
$ BASE_RPC=<url> forge test --match-path 'test/*.fork.t.sol'
```
