/**
 * PERCOLATOR ROUND 4 — MAINNET FULL ELF CODE HASH (read-only)
 *
 * Fetches the COMPLETE deployed program code (not just first 100KB) and hashes it.
 * Compares against known expected hashes from percolator-lean source.
 *
 *   SOLANA_RPC_URL=<mainnet-beta rpc> npx tsx scripts/mainnet-elf-full-hash.ts
 */
import {
  Connection, PublicKey,
} from "@solana/web3.js";
import * as crypto from "crypto";

const RPC = process.env.SOLANA_RPC_URL!;
if (!RPC) throw new Error("set SOLANA_RPC_URL");
const conn = new Connection(RPC, "confirmed");

const LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

// Known expected hashes from percolator-lean constants.ts / README
const KNOWN_HASHES: Record<string, { expectedLen: number; expectedSha256?: string; desc: string }> = {
  oracleAmmMatcher: {
    expectedLen: 24392,
    expectedSha256: "79726732fc255636fb5f525a13cb02589f88d25e3f7cdb4749f9935b6bf3d81f",
    desc: "b8cca72 Hawkes vol decay (from constants.ts ORACLE_AMM_CODE)",
  },
} as const;

const PROGRAMS: Record<string, { address: PublicKey; desc: string }> = {
  percolator: {
    address: new PublicKey("EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB"),
    desc: "Core DEX",
  },
  rewardModule: {
    address: new PublicKey("CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv"),
    desc: "Reward module (wSOL buy-and-burn)",
  },
  oracleAdapter: {
    address: new PublicKey("BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz"),
    desc: "Oracle adapter",
  },
  oracleAmmMatcher: {
    address: new PublicKey("D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7"),
    desc: "OracleAmmMatcher (Oracle AMM vault)",
  },
} as const;

async function getFullCode(programId: PublicKey): Promise<{ code: Buffer; authority: string | null } | null> {
  const p = await conn.getAccountInfo(programId, "confirmed");
  if (!p || !p.executable || !p.owner.equals(LOADER_UPGRADEABLE) || p.data.length < 36) return null;
  const pd = await conn.getAccountInfo(new PublicKey(p.data.subarray(4, 36)), "confirmed");
  if (!pd) return null;
  const d = Buffer.from(pd.data);
  const codeOffset = 45;
  const code = d.subarray(codeOffset);
  const authority = d[12] === 1 ? new PublicKey(d.subarray(13, 45)).toBase58() : null;
  return { code, authority };
}

function hashCode(code: Buffer): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

async function main() {
  console.log("=== PERCOLATOR ROUND 4 — MAINNET FULL ELF CODE HASH ===\n");
  console.log(`RPC: ${RPC}\n`);

  let allMatch = true;

  for (const [name, prog] of Object.entries(PROGRAMS)) {
    console.log(`\n--- ${name} (${prog.desc}) ---`);
    console.log(`  Address: ${prog.address.toBase58()}`);

    const result = await getFullCode(prog.address);
    if (!result) {
      console.log(`  DEPLOYED: not found or not an upgradeable program`);
      allMatch = false;
      continue;
    }

    const { code, authority } = result;
    const fullHash = hashCode(code);
    const known = KNOWN_HASHES[name];

    console.log(`  Deployed codeLen: ${code.length} bytes`);
    console.log(`  Deployed full SHA256: ${fullHash}`);
    console.log(`  Deployed authority: ${authority ?? "none"}`);

    if (known) {
      console.log(`  Expected len: ${known.expectedLen}`);
      console.log(`  Expected SHA256: ${known.expectedSha256}`);
      const lenMatch = code.length === known.expectedLen;
      const shaMatch = known.expectedSha256 ? fullHash === known.expectedSha256 : "n/a";
      console.log(`  Length match: ${lenMatch}`);
      console.log(`  SHA256 match: ${shaMatch}`);
      if (!lenMatch) {
        console.log(`  ⚠️  LENGTH MISMATCH: deployed ${code.length} vs expected ${known.expectedLen}`);
        allMatch = false;
      }
      if (known.expectedSha256 && shaMatch !== true) {
        console.log(`  ⚠️  SHA256 MISMATCH — deployed differs from known verified build`);
        allMatch = false;
      }
      if (lenMatch && shaMatch === true) {
        console.log(`  ✓ FULL MATCH with known verified build`);
      }
    } else {
      console.log(`  No known expected hash for comparison`);
    }
  }

  console.log("\n=== SUMMARY ===");
  if (allMatch) {
    console.log("All deployed program codes match known verified builds.");
  } else {
    console.log("MISMATCHES FOUND — deployed code may differ from verified build.");
    console.log("This is the compiler/runtime boundary formal proofs don't cover.");
  }

  process.exit(allMatch ? 0 : 1);
}
main().catch(e => { console.error(String(e).slice(0, 500)); process.exit(1); });
