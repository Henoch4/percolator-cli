# Percolator Round 4 — Build & Compare Protocol

This document explains how to build `percolator-lean` from source and compare the built `.so` ELF binaries against the deployed mainnet program accounts. Any mismatch indicates a potential compiler/runtime deviation — the exact boundary that formal Lean 4 proofs do NOT cover.

## Prerequisites (Linux or WSL2)

You need **Lean 4 v4.36.0** + `lean-svm` as a sibling directory.

### Install Lean 4 via elan

```bash
# Install elan (Lean toolchain manager)
curl https://elan.leanprover.org/install.sh | sh -s -- -y
source $HOME/.elan/env

# Install Lean 4 toolchain
elan toolchain install leanprover/lean4:v4.36.0
elan override set leanprover/lean4:v4.36.0

# Verify
lean --version      # lean version 4.36.0
lake --version      # lake version 1.3.0
```

## Clone Repos as Siblings

```bash
cd ~
git clone https://github.com/aeyakovenko/percolator-lean.git
git clone https://github.com/aeyakovenko/lean-svm.git

ls -la
# Should see: percolator-lean/  lean-svm/
```

## Build All Programs to .so ELF Binaries

```bash
cd ~/percolator-lean
lake build

mkdir -p build

lake exe lean-svm build Percolator.Program Percolator.Program.entrypoint -o build/percolator.so
lake exe lean-svm build Percolator.RewardModule Percolator.RewardModule.entrypoint -o build/reward_module.so
lake exe lean-svm build Percolator.OracleAdapter Percolator.OracleAdapter.entrypoint -o build/oracle_adapter.so
lake exe lean-svm build Percolator.OracleAmmMatcher Percolator.OracleAmmMatcher.entrypoint -o build/oracle_amm_matcher.so
lake exe lean-svm build Percolator.PercolatorVault Percolator.PercolatorVault.entrypoint -o build/percolator_vault.so
lake exe lean-svm build Percolator.Matcher Percolator.Matcher.entrypoint -o build/matcher.so

# Verify all .so files exist
ls -la build/*.so
```

Expected sizes (from the README):
| Program | Expected Size |
|---------|--------------|
| percolator.so | 91,800 B |
| reward_module.so | 20,712 B |
| oracle_adapter.so | 20,360 B |
| oracle_amm_matcher.so | 24,392 B (b8cca72 revision) |
| percolator_vault.so | 20,328 B |
| matcher.so | 6,280 B |

## Compare Deployed Mainnet vs Locally Built

Run the comparison script:

```bash
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com npx tsx scripts/compare-elf-hashes.ts
```

This will:
1. Fetch each deployed program's full code account from mainnet
2. Compute SHA256 of the full code
3. Compare against your locally-built `.so` files (if you pass `--local-dir build/`)
4. Report any mismatches

### If Sizes Match but Hashes Differ

The deployed binary differs from source even though size is the same. This could indicate:
- Different compiler flags
- Different Lean 4 version
- Injected code in the deployed binary

**Next step:** Disassemble both and diff the `.text` sections.

### If Sizes Differ

Test if it's just `--max-len` padding:

```bash
npx tsx scripts/test-padding.ts build/oracle_amm_matcher.so 45520
```

This pads your built binary with zeros to 45,520 bytes and hashes it. If the padded hash matches the deployed hash, it's just padding — no exploit surface.

## Expected Results

| Outcome | Interpretation | Action |
|---------|---------------|--------|
| All hashes match | Deployed = verified source | No exploit surface here |
| oracleAmmMatcher mismatch only | Deployed AMM differs from source | Investigate binary for modifications |
| All programs mismatch | Entire deployment rebuilt differently | Check `--max-len` padding first |
| percolator core mismatch | Core DEX differs | Highest severity — affects all instructions |

## Known Deployed Hashes (Mainnet Round 4)

| Program | Address | Deployed Size | Deployed SHA256 |
|---------|---------|--------------|-----------------|
| percolator | `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB` | 160,000 B | `5879dc3b8b40bc7da1d1580055eb1f2a9ee3ba7e7d4c7f8853383e888350a1fc` |
| rewardModule | `CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv` | 40,000 B | `804335cb54a8c38f1f8cb010bf3e13b93e171bd43836199c80c44c3fc29974bc` |
| oracleAdapter | `BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz` | 40,000 B | `24f95b54c7e2fefb9457ac6daaa179157f8d1ad7e3a370d46875c3a3b5122776` |
| oracleAmmMatcher | `D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7` | 45,520 B | `28c5196564cfa664ca2490d98e0c7f8926bdae2bede6a7d63021c0dbff8913ae` |

## Expected Hashes from Verified Source

| Program | Expected Size | Expected SHA256 | Source Revision |
|---------|--------------|-----------------|-----------------|
| oracleAmmMatcher (b8cca72) | 24,392 B | `79726732fc255636fb5f525a13cb02589f88d25e3f7cdb4749f9935b6bf3d81f` | b8cca72 |
| oracleAmmMatcher (b8208ca) | 24,416 B | `b5c3b57a70890a511c06ac21286118ece6fc356efb20da0a38923413848fc80d` | b8208ca |
| oracleAmmMatcher (3faf5b3) | 22,760 B | `6432ea05677fb34b724a0e3aad6fc741bca41d9f9a44b24c01bec34284b58f34` | 3faf5b3 |
