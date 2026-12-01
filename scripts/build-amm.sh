#!/bin/bash
set -e
export PATH=/root/.elan/bin:/root/.elan/toolchains/leanprover/lean4-v4.36.0/bin:$PATH
cd /root/percolator-lean
lake exe lean-svm build Percolator.OracleAmmMatcher Percolator.OracleAmmMatcher.entrypoint -o build/oracle_amm_matcher.so
sha256sum build/oracle_amm_matcher.so
ls -la build/oracle_amm_matcher.so