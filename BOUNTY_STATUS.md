# Percolator Round 4 Bounty — Status Scorecard

**Repo:** https://github.com/Henoch4/percolator-cli  
**Target:** percolator-lean Round 4 mainnet deployment  
**Total Prize:** $4,206.90 (5 targets × $841.38)  
**Last Updated:** 2026-12-01

## Deployed Mainnet Programs

| Program | Address | Deployed Size | Deployed SHA256 | Authority |
|---------|---------|--------------|-----------------|-----------|
| percolator (Core DEX) | `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB` | 160,000 B | `5879dc3b8b40bc7da1d1580055eb1f2a9ee3ba7e7d4c7f8853383e888350a1fc` | `A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK` |
| rewardModule (wSOL buy-and-burn) | `CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv` | 40,000 B | `804335cb54a8c38f1f8cb010bf3e13b93e171bd43836199c80c44c3fc29974bc` | `A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK` |
| oracleAdapter | `BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz` | 40,000 B | `24f95b54c7e2fefb9457ac6daaa179157f8d1ad7e3a370d46875c3a3b5122776` | `A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK` |
| oracleAmmMatcher (Oracle AMM vault) | `D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7` | 45,520 B | `28c5196564cfa664ca2490d98e0c7f8926bdae2bede6a7d63021c0dbff8913ae` | `A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK` |

## Five Prize Targets ($841.38 each)

| # | Target | Address | Status |
|---|--------|---------|--------|
| 1 | BTC insurance | `9LzCRhTBJX4dWydKXE9qiXPzn6W6Hu81X1nckj2nvmeJ` | Untested |
| 2 | ETH insurance | `H5pNGMeRz4w6C2xPRUtbyqM7VYfvsakB65H6NQjUZCxF` | Untested |
| 3 | Vault portfolio | `4oqFBi5VnGrUiwPEC8SZ9kJXHQi2QSucCBQE3TtGMMj7` | Untested |
| 4 | User cross position | `9vtoSvrhv5vw7qt6oUdBw835B4pejrmbjWmie3uz2RMh` | Untested |
| 5 | AMM vault | `FZ2C2kHZAumbmW4fSTgPbFbYYsHEwGEoBNDzVSW5UUCQ`, ctx `9Uma1UzFPj3oV1snyR9XqGWs4pCSa36aquQBpwJbDYtJ` | Untested |

## Attack Vectors Tested (Devnet)

| Vector | Script | Result |
|--------|--------|--------|
| Insurance share inflation (round 1) | `_lean-exploit.ts` | BLOCKED |
| Cross-margin hostile-oracle insurance drain (round 2) | `_lean-xmargin-drain.ts` | BLOCKED |
| Insurance 1-atom deposit inflation | `_lean-repro-insurance.ts` | BLOCKED |
| Full theft/oracle/insurance surface | `lean-bounty-validate.ts` | GO — 42 checks, 0 breaches |
| All 20 core ops + PropAMM + adapter | `devnet-smoke.ts` | 45/45 passed |
| Deficit mode (115) — new opens after bankruptcy | `round4-deficit-hunt.ts` | Working as designed (`adlHaircutActive`) |
| Oracle clamp (dt≤1 halved band) | `round4-deficit-hunt.ts` | Enforced |
| AMM latency arbitrage | `round4-amm-arb.ts` | Blocked by ramp cooldown |
| Reward belowMinBatch (408) | `round4-reward.ts` | Correctly rejects |
| Reward StartEpoch | `round4-reward.ts` | Works correctly |

## Unexplored Vectors (Highest Priority)

| # | Vector | Why It Matters | Status |
|---|--------|---------------|--------|
| 1 | **Deployed ELF vs source hash mismatch** | `oracleAmmMatcher` deployed 45,520 B vs expected 24,392 B. SHA256 `28c51965…` ≠ `79726732…` | **UNTESTED** — Build from source, compare |
| 2 | **Lean 4 → TS client mismatch** | `src/lean/instructions.ts` is hand-translated from Lean 4. Any deviation = exploit surface | UNTESTED |
| 3 | **Cross-beta correlated markets** | BTC+ETH share `corrGroup=1` in OracleAmm ctx | UNTESTED |
| 4 | **Deficit mode escrow release** | Winners' PnL escrowed until legs flat — can it be manipulated? | UNTESTED |
| 5 | **Oracle clamp timing** | `effMaxMaxBps` halves at dt≤1. Can rapid consecutive pushes bypass? | PARTIALLY TESTED (devnet slot timing unreliable) |

## How to Contribute

1. **Build percolator-lean from source** (Linux/WSL2 with Lean 4 v4.36.0 + lean-svm)
2. **Hash the built `.so` files** and compare to deployed mainnet hashes
3. **Run attack scripts** on devnet against `LEAN_DEVNET` program IDs
4. **Document results** in `BOUNTY_STATUS.md`
5. **Push to your fork** of `Henoch4/percolator-cli`

## Rules

- Mainnet-only execution pays. Devnet reproductions pay $0.
- Fixes can land at any time — speed matters.
- Never test out-of-scope assets.
- Never fabricate findings.
