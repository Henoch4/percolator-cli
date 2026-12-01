#!/bin/bash
set -e

export PATH=/root/.elan/bin:/root/.elan/toolchains/leanprover/lean4-v4.36.0/bin:$PATH

cd /root/percolator-lean

# Build
lake build

mkdir -p build

lake exe lean-svm build Percolator.Program Percolator.Program.entrypoint -o build/percolator.so
lake exe lean-svm build Percolator.RewardModule Percolator.RewardModule.entrypoint -o build/reward_module.so
lake exe lean-svm build Percolator.OracleAdapter Percolator.OracleAdapter.entrypoint -o build/oracle_adapter.so
lake exe lean-svm build Percolator.OracleAmmMatcher Percolator.OracleAmmMatcher.entrypoint -o build/oracle_amm_matcher.so
lake exe lean-svm build Percolator.PercolatorVault Percolator.PercolatorVault.entrypoint -o build/percolator_vault.so
lake exe lean-svm build Percolator.Matcher Percolator.Matcher.entrypoint -o build/matcher.so

# Hash all built files
cd build
sha256sum *.so
ls -la *.so
