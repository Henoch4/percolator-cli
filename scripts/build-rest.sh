#!/bin/bash
set -e
export PATH=/root/.elan/bin:/root/.elan/toolchains/leanprover/lean4-v4.36.0/bin:$PATH
cd /root/percolator-lean

echo "=== Building percolator ==="
lake exe lean-svm build Percolator.Program Percolator.Program.entrypoint -o build/percolator.so
sha256sum build/percolator.so
ls -la build/percolator.so

echo ""
echo "=== Building reward_module ==="
lake exe lean-svm build Percolator.RewardModule Percolator.RewardModule.entrypoint -o build/reward_module.so
sha256sum build/reward_module.so
ls -la build/reward_module.so

echo ""
echo "=== Building oracle_adapter ==="
lake exe lean-svm build Percolator.OracleAdapter Percolator.OracleAdapter.entrypoint -o build/oracle_adapter.so
sha256sum build/oracle_adapter.so
ls -la build/oracle_adapter.so
