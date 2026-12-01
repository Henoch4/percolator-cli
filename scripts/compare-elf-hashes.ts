/**
 * PERCOLATOR ROUND 4 — Deployed vs Locally Built ELF Comparison
 *
 * Compares deployed mainnet program code against locally built .so files
 * from percolator-lean source. Any mismatch is a potential exploit lead
 * — the compiler/runtime boundary that formal Lean 4 proofs do NOT cover.
 *
 * Prerequisites:
 *   1. Build percolator-lean from source on Linux with Lean 4 v4.36.0 + lean-svm
 *   2. Place built .so files in scripts/build/ directory
 *   3. Run: SOLANA_RPC_URL=<mainnet> npx tsx scripts/compare-elf-hashes.ts
 *
 * Usage:
 *   SOLANA_RPC_URL=https://api.mainnet-beta.solana.com npx tsx scripts/compare-elf-hashes.ts
 *   SOLANA_RPC_URL=https://api.mainnet-beta.solana.com npx tsx scripts/compare-elf-hashes.ts --local-dir ./build
 */

import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";

const RPC = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const LOCAL_DIR = process.env.LOCAL_DIR ?? path.join(__dirname, "build");
const conn = new Connection(RPC, "confirmed");
const LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

const DEPLOYED: Record<string, { address: string; expectedSize: number; expectedSha256?: string }> = {
  percolator: {
    address: "EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB",
    expectedSize: 91800,
  },
  rewardModule: {
    address: "CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv",
    expectedSize: 20712,
  },
  oracleAdapter: {
    address: "BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz",
    expectedSize: 20360,
  },
  oracleAmmMatcher: {
    address: "D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7",
    expectedSize: 24392,
    expectedSha256: "79726732fc255636fb5f525a13cb02589f88d25e3f7cdb4749f9935b6bf3d81f",
  },
};

async function getDeployedCode(programId: PublicKey): Promise<{ code: Buffer; authority: string | null } | null> {
  const acct = await conn.getAccountInfo(programId, "confirmed");
  if (!acct || !acct.executable || !acct.owner.equals(LOADER_UPGRADEABLE) || acct.data.length < 36) return null;

  const codeLoaderPk = new PublicKey(acct.data.subarray(4, 36));
  const codeAcct = await conn.getAccountInfo(codeLoaderPk, "confirmed");
  if (!codeAcct) return null;

  const codeData = codeAcct.data;
  const codeOffset = 45;
  const code = codeData.subarray(codeOffset);
  const authority = acct.data[12] === 1 ? new PublicKey(acct.data.subarray(13, 45)).toBase58() : null;

  return { code, authority };
}

function hashCode(code: Buffer): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

function loadLocalFile(name: string): Buffer | null {
  const localPath = path.join(LOCAL_DIR, name);
  try {
    return fs.readFileSync(localPath);
  } catch {
    return null;
  }
}

async function main() {
  console.log("=== PERCOLATOR ROUND 4 — Deployed vs Locally Built ELF Comparison ===\n");
  console.log(`RPC: ${RPC}`);
  console.log(`Local build dir: ${LOCAL_DIR}\n`);

  let allMatch = true;
  let anyBuilt = false;

  for (const [name, prog] of Object.entries(DEPLOYED)) {
    console.log(`\n--- ${name} ---`);
    console.log(`  Address: ${prog.address}`);
    console.log(`  Expected size: ${prog.expectedSize} bytes`);
    if (prog.expectedSha256) console.log(`  Expected SHA256: ${prog.expectedSha256}`);

    // Fetch deployed
    const deployed = await getDeployedCode(new PublicKey(prog.address));
    if (!deployed) {
      console.log(`  ERROR: Could not read deployed program`);
      allMatch = false;
      continue;
    }

    console.log(`  Deployed size: ${deployed.code.length} bytes`);
    console.log(`  Deployed SHA256: ${hashCode(deployed.code)}`);
    console.log(`  Deployed authority: ${deployed.authority ?? "none"}`);

    // Load local build
    const localFile = loadLocalFile(`${name}.so`);
    if (localFile) {
      anyBuilt = true;
      const localHash = hashCode(localFile);
      console.log(`  Local size: ${localFile.length} bytes`);
      console.log(`  Local SHA256: ${localHash}`);

      const sizeMatch = localFile.length === deployed.code.length;
      const shaMatch = localHash === hashCode(deployed.code);

      console.log(`  Size match: ${sizeMatch}`);
      console.log(`  SHA256 match: ${shaMatch}`);

      if (!sizeMatch) {
        console.log(`  ⚠️  SIZE MISMATCH: deployed ${deployed.code.length} vs local ${localFile.length}`);
        allMatch = false;
      }
      if (!shaMatch) {
        console.log(`  ⚠️  SHA256 MISMATCH: deployed differs from local build`);
        allMatch = false;
      }
      if (sizeMatch && shaMatch) {
        console.log(`  ✓ MATCHES local build`);
      }
    } else {
      console.log(`  No local build found at ${LOCAL_DIR}/${name}.so`);
      console.log(`  Build it with: lake exe lean-svm build Percolator.${name[0].toUpperCase() + name.slice(1)} ...`);
    }
  }

  console.log("\n=== SUMMARY ===");
  if (allMatch && anyBuilt) {
    console.log("All deployed programs match locally built versions.");
  } else if (!anyBuilt) {
    console.log("No local builds found. Build percolator-lean from source first:");
    console.log("  cd percolator-lean && lake build");
    console.log("  lake exe lean-svm build ...");
  } else {
    console.log("MISMATCHES FOUND — deployed code may differ from verified build.");
    console.log("This is the compiler/runtime boundary formal proofs don't cover.");
  }

  process.exit(allMatch && anyBuilt ? 0 : 1);
}

main().catch(console.error);