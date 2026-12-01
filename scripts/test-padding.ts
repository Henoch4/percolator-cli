/**
 * PERCOLATOR ROUND 4 — Padding Test
 *
 * Tests whether a deployed program's larger size is just zero-padding of the
 * locally built .so, or if the deployed binary genuinely differs from source.
 *
 * Usage:
 *   npx tsx scripts/test-padding.ts build/oracle_amm_matcher.so 45520
 *
 * If the padded hash matches the deployed hash, it's just padding — no exploit surface.
 * If they differ, the deployed binary has real code differences — investigate.
 */

import * as fs from "fs";
import * as crypto from "crypto";

const localPath = process.argv[2];
const targetSize = parseInt(process.argv[3], 10);
const deployedHash = process.argv[4]; // optional: paste deployed SHA256 here

if (!localPath || !targetSize) {
  console.log("Usage: npx tsx scripts/test-padding.ts <local-so-file> <target-size-bytes> [deployed-sha256]");
  process.exit(1);
}

const local = fs.readFileSync(localPath);
console.log(`Local file: ${localPath}`);
console.log(`Local size: ${local.length} bytes`);
console.log(`Local SHA256: ${crypto.createHash("sha256").update(local).digest("hex")}`);

if (local.length > targetSize) {
  console.log(`ERROR: Local file (${local.length} B) is already larger than target size (${targetSize} B)`);
  process.exit(1);
}

// Pad with zeros
const padded = Buffer.alloc(targetSize, 0);
local.copy(padded);

const paddedHash = crypto.createHash("sha256").update(padded).digest("hex");
console.log(`\nPadded size: ${padded.length} bytes`);
console.log(`Padded SHA256: ${paddedHash}`);

if (deployedHash) {
  const match = paddedHash === deployedHash;
  console.log(`\nDeployed SHA256: ${deployedHash}`);
  console.log(`Padded match: ${match}`);
  if (match) {
    console.log("  → The deployed binary is just the local build zero-padded. No exploit surface here.");
  } else {
    console.log("  → The deployed binary genuinely differs from the locally built source.");
    console.log("  → This is a potential compiler/runtime deviation worth investigating.");
  }
} else {
  console.log(`\nNo deployed hash provided. Paste the deployed SHA256 as a third argument to compare.`);
}
