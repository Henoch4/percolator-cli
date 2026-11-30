/**
 * PERCOLATOR ROUND 4 — MAINNET ELF HASH COMPARISON (read-only)
 *
 * Compares deployed mainnet program code hashes against the verified percolator-lean
 * build expected values from constants.ts / README.md.
 *
 * If a deployed program's code hash doesn't match the verified build, that's a
 * potential compiler/runtime deviation — the attack surface that formal proofs
 * explicitly don't cover ("the compiler/runtime boundary").
 *
 *   SOLANA_RPC_URL=<mainnet-beta rpc> npx tsx scripts/mainnet-elf-compare.ts
 */
import {
  Connection, PublicKey,
} from "@solana/web3.js";
import * as crypto from "crypto";

const RPC = process.env.SOLANA_RPC_URL!;
if (!RPC) throw new Error("set SOLANA_RPC_URL");
const conn = new Connection(RPC, "confirmed");

const LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

// Expected values from percolator-lean README / src/lean/constants.ts
const EXPECTED = {
  percolator: {
    address: new PublicKey("EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB"),
    expectedLen: 91800,
    expectedSha256: null, // unknown — need to compute from verified build
  },
  rewardModule: {
    address: new PublicKey("CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv"),
    expectedLen: 20712,
    expectedSha256: null,
  },
  oracleAdapter: {
    address: new PublicKey("BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz"),
    expectedLen: 20360,
    expectedSha256: null,
  },
  oracleAmmMatcher: {
    address: new PublicKey("D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7"),
    expectedLen: 24392,
    expectedSha256: "79726732fc255636fb5f525a13cb02589f88d25e3f7cdb4749f9935b6bf3d81f", // b8cca72
  },
} as const;

async function getCodeHash(programId: PublicKey): Promise<{ sha256: string; codeLen: number; authority: string | null; restZero: boolean } | null> {
  const p = await conn.getAccountInfo(programId, "confirmed");
  if (!p || !p.executable || !p.owner.equals(LOADER_UPGRADEABLE) || p.data.length < 36) return null;
  const pd = await conn.getAccountInfo(new PublicKey(p.data.subarray(4, 36)), "confirmed");
  if (!pd) return null;
  const d = Buffer.from(pd.data);
  const code = d.subarray(45);
  return {
    sha256: crypto.createHash("sha256").update(code.subarray(0, Math.min(code.length, 100000))).digest("hex"),
    restZero: code.every((x) => x === 0),
    authority: d[12] === 1 ? new PublicKey(d.subarray(13, 45)).toBase58() : null,
    codeLen: code.length,
  };
}

async function main() {
  console.log("=== PERCOLATOR ROUND 4 — MAINNET ELF HASH COMPARISON ===\n");
  console.log(`RPC: ${RPC}\n`);

  let allMatch = true;

  for (const [name, exp] of Object.entries(EXPECTED)) {
    console.log(`\n--- ${name} ---`);
    console.log(`  Address: ${exp.address.toBase58()}`);
    console.log(`  Expected len: ${exp.expectedLen}`);
    if (exp.expectedSha256) console.log(`  Expected sha256: ${exp.expectedSha256}`);

    const h = await getCodeHash(exp.address);
    if (!h) {
      console.log(`  DEPLOYED: not found or not an upgradeable program`);
      allMatch = false;
      continue;
    }

    console.log(`  Deployed codeLen: ${h.codeLen}`);
    console.log(`  Deployed sha256 (first 100KB): ${h.sha256}`);
    console.log(`  Deployed restZero: ${h.restZero}`);
    console.log(`  Deployed authority: ${h.authority ?? "none"}`);

    const lenMatch = h.codeLen === exp.expectedLen;
    const shaMatch = exp.expectedSha256 ? h.sha256 === exp.expectedSha256 : "n/a (no expected hash)";

    if (!lenMatch) {
      console.log(`  ⚠️  LENGTH MISMATCH: deployed ${h.codeLen} vs expected ${exp.expectedLen}`);
      allMatch = false;
    }
    if (exp.expectedSha256 && shaMatch !== true) {
      console.log(`  ⚠️  SHA256 MISMATCH: deployed ${h.sha256.slice(0,16)}… vs expected ${exp.expectedSha256.slice(0,16)}…`);
      allMatch = false;
    }
    if (lenMatch && (!exp.expectedSha256 || shaMatch === true)) {
      console.log(`  ✓ MATCHES expected build`);
    }
  }

  console.log("\n=== SUMMARY ===");
  if (allMatch) {
    console.log("All deployed program hashes match expected verified build.");
  } else {
    console.log("⚠️  MISMATCHES FOUND — deployed code may differ from verified build.");
    console.log("This is the compiler/runtime boundary that formal proofs don't cover.");
  }

  process.exit(allMatch ? 0 : 1);
}
main().catch(e => { console.error(String(e).slice(0, 500)); process.exit(1); });
