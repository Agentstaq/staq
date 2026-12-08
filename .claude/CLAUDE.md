# STAQ

- **No comments in code.** CI enforces it with `pnpm comments`. Say it in a name or a test, and put a decision worth keeping in an ADR. See `docs/adr/0001-no-comments.md`.
- **Read the relevant ADRs before changing a file.** The index in `docs/adr/README.md` says which decisions apply to which files.
- **Removing old comments:** use the `/delete-comment` skill.
- **Setting up a reserve needs only 0.000001 USDC and gas under a cent.** Not 0.002 ETH: `minGasBufferWei` applies only to ETH saves (`allocateNative`), which STAQ never uses. The operator never deploys reserves; only the user's wallet can. See `docs/adr/0018-reserve-setup-needs-only-a-little-usdc.md`.
