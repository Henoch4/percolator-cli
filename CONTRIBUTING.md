# Contributing to Percolator Bounty Research

This repository contains attack harnesses, recon scripts, and ELF hash comparison tools for the Percolator Round 4 bug bounty on Solana mainnet.

## Repository Structure

```
scripts/
├── mainnet-recon.ts          # Read-only mainnet bounty target recon (free)
├── mainnet-elf-compare.ts    # First-pass ELF size/hash comparison
├── mainnet-elf-full-hash.ts  # Full code hash comparison (not just first 100KB)
├── build-and-compare.md      # How to build percolator-lean from source
├── round4-deficit-hunt.ts    # Deficit mode + oracle clamp test (devnet)
├── round4-reward-race.ts     # Full reward auction flow (devnet)
├── round4-vol-decay-probe.ts # Hawkes vol decay / Theorem 7E probe (devnet)
├── round4-amm-arb.ts         # AMM latency arbitrage test (devnet)
├── round4-oracle-dt1.ts      # Oracle same-slot clamp test (devnet)
├── round4-attack-harness.ts  # Combined attack harness (devnet)
├── round4-latency-arb.ts     # Stale-quote latency arb (devnet)
├── round4-minimal.ts         # Minimal initPortfolio test (devnet)
├── round4-oracle-reward.ts   # Oracle + reward module test (devnet)
├── round4-reward.ts          # Reward module basic test (devnet)
└── tests/                    # Unit tests
```

## Getting Started

### Option 1: Run Recon Only (Free, No Funds Needed)

```bash
git clone https://github.com/Henoch4/percolator-cli.git
cd percolator-cli
pnpm install
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com npx tsx scripts/mainnet-recon.ts
```

This reads the live bounty targets on mainnet without sending any transactions.

### Option 2: Build percolator-lean from Source (Linux Required)

You need **Lean 4 v4.36.0** + `lean-svm` as a sibling directory:

```bash
# Install Lean
curl https://elan.leanprover.org/install.sh | sh -s -- -y
source $HOME/.elan/env
elan toolchain install leanprover/lean4:v4.36.0
elan override set leanprover/lean4:v4.36.0

# Clone repos as siblings
cd ~
git clone https://github.com/aeyakovenko/percolator-lean.git
git clone https://github.com/aeyakovenko/lean-svm.git

# Build
cd percolator-lean
lake build
mkdir -p build
lake exe lean-svm build Percolator.OracleAmmMatcher Percolator.OracleAmmMatcher.entrypoint -o build/oracle_amm_matcher.so
lake exe lean-svm build Percolator.Program Percolator.Program.entrypoint -o build/percolator.so
lake exe lean-svm build Percolator.RewardModule Percolator.RewardModule.entrypoint -o build/reward_module.so
lake exe lean-svm build Percolator.OracleAdapter Percolator.OracleAdapter.entrypoint -o build/oracle_adapter.so

# Hash and compare
sha256sum build/*.so
```

Compare the output against the deployed mainnet hashes in `BOUNTY_STATUS.md`.

## Running Attack Scripts (Devnet)

All attack scripts run against `LEAN_DEVNET` program IDs. They cost nothing:

```bash
SOLANA_RPC_URL=https://api.devnet.solana.com FUNDER_KEYPAIR=~/.config/solana/id.json npx tsx scripts/round4-deficit-hunt.ts
```

Replace `round4-deficit-hunt.ts` with any other script name.

## Rules

- **Mainnet-only execution pays.** Devnet work pays $0 per bounty rules.
- **Fixes can land at any time.** Speed matters.
- **Never test out-of-scope assets.**
- **Never fabricate findings.** If you didn't exploit it, don't report it.

## What We're Looking For

The highest-value untested vector is the **compiler/runtime boundary**: deployed ELF binaries that differ from the verified Lean source. If you build `percolator-lean` from source and the `.so` hash doesn't match the deployed mainnet hash, you've found a potential exploit vector.

See `BOUNTY_STATUS.md` for the current list of tested and untested vectors.
