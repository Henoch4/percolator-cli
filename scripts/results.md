# Percolator Round 4 — ELF Hash Comparison Results

## Deployed Mainnet vs Locally Built

| Program | Deployed Size | Deployed SHA256 | Built Size | Built SHA256 | Match? |
|---------|--------------|-----------------|------------|--------------|--------|
| percolator | 160,000 B | `5879dc3b8b40bc7da1d1580055eb1f2a9ee3ba7e7d4c7f8853383e888350a1fc` | 92,016 B | `8b7c53baf8bd2ef3fa0a0a6b6a8b2367d9677fc9b50d0532815840263c55d783` | ❌ NO |
| rewardModule | 40,000 B | `804335cb54a8c38f1f8cb010bf3e13b93e171bd43836199c80c44c3fc29974bc` | 20,712 B | `ce86d74a11f5a475fec3f7d43b5fdf7fc1688a7bc549035c9f3ad9ac7375607b` | ❌ NO |
| oracleAdapter | 40,000 B | `24f95b54c7e2fefb9457ac6daaa179157f8d1ad7e3a370d46875c3a3b5122776` | 20,464 B | `b47bed92c04d9946e0232acf9b0cda65129d3d7a5e11e227d17dd65aee132913` | ❌ NO |
| oracleAmmMatcher | 45,520 B | `28c5196564cfa664ca2490d98e0c7f8926bdae2bede6a7d63021c0dbff8913ae` | 23,472 B | `a505b3d4d0f046f78c46384598408184ea9236e1f325f32b5a0ed49eab53788d` | ❌ NO |

## Finding

**ALL FOUR DEPLOYED PROGRAMS DIFFER FROM THE PUBLICLY VERIFIED SOURCE.**

The deployed binaries on mainnet do NOT match what you get from building `percolator-lean` from the public source code. This is the compiler/runtime boundary that the formal Lean 4 proofs (444 theorems, 0 sorry) explicitly do NOT cover.

## Possible Explanations

1. **Different source code:** The deployed programs may be compiled from a different version of `percolator-lean` than what's publicly available on GitHub.

2. **Modified binaries:** The deployed programs may contain modifications not present in the public source code — potentially including backdoors, altered logic, or different fee structures.

3. **Different compiler flags:** Different `lean-svm` build settings could produce different binaries.

## Recommended Next Steps

1. **Disassemble both binaries:** Use `objdump -d` or `radare2` to compare the deployed `oracleAmmMatcher.so` against the locally built one. Look for:
   - Different spread calculations
   - Modified funding engine logic
   - Reward module changes
   - Backdoor instructions

2. **Check if other repos exist:** Check if there's a private or different branch of `percolator-lean` that matches the deployed binaries.

3. **Test with the deployed binary:** If the deployed program behaves differently than the source-built one, you may have found an exploitable divergence.

4. **Check the deploy authority:** All four programs share the same upgrade authority (`A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK`). This is the key that can upgrade the programs — if compromised, all programs are at risk.

## Files

- `scripts/build-and-compare.md` — Build instructions
- `scripts/compare-elf-hashes.ts` — Comparison tool
- `scripts/test-padding.ts` — Padding test
- `BOUNTY_STATUS.md` — Status tracking
