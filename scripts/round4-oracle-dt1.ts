/**
 * PERCOLATOR ROUND 4 — ORACLE CLAMP dt==1 (devnet)
 *
 * Pushes UpdateOracle, waits exactly 1 slot, then pushes again.
 * Measures actual dt and tests if exceeding the halved band is rejected.
 *
 *   SOLANA_RPC_URL=<devnet> FUNDER_KEYPAIR=<path> npx tsx scripts/round4-oracle-dt1.ts
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_DEVNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, POS_SCALE, TRADE_MODE,
  leanErrorName, assertDevnet,
  initDex, createMarket, updateOracle, initPortfolio, depositCollateral, trade,
  packFundingCfg,
  deriveDexVault, parseMarket,
  type MarketParams, type VaultAccounts,
} from "../src/lean/index.js";

const RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(RPC, "confirmed");
const P = LEAN_DEVNET.percolator;
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(
  fs.readFileSync(process.env.FUNDER_KEYPAIR ?? `${process.env.HOME}/.config/solana/id.json`, "utf8"))));

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) {
  for (let i = 0; ; i++) {
    try { return await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [funder, ...signers], { commitment: "confirmed" }); }
    catch (e) { if (i < 4 && /429|Too Many|block height|timed out/i.test(String(e))) { await sleep(1000 * (i + 1)); continue; } throw e; } }
}
async function newAcc(o: PublicKey, sz: number) {
  const kp = Keypair.generate();
  const lam = await conn.getMinimumBalanceForRentExemption(sz);
  await send("newAcc", [SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: kp.publicKey, lamports: lam, space: sz, programId: o })], [kp]);
  return kp;
}
const U = (n: bigint) => (Number(n) / 1e6).toFixed(4);
const mktOf = async (m: PublicKey) => parseMarket(Buffer.from((await conn.getAccountInfo(m))!.data));

async function trySim(ixs: TransactionInstruction[], signers: Keypair[]): Promise<number | string | null> {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = funder.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  tx.sign(funder, ...signers);
  const r = (await conn.simulateTransaction(tx)).value;
  if (!r.err) return null;
  const ie = (r.err as any).InstructionError;
  if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) return ie[1].Custom as number;
  return JSON.stringify(r.err).slice(0, 100);
}

async function main() {
  await assertDevnet(conn);
  console.log("=== ORACLE CLAMP dt==1 TEST (devnet) ===\n");

  const mint = await createMint(conn, funder, funder.publicKey, null, 6);
  const feeVault = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  const fTok = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  await mintTo(conn, funder, mint, fTok, funder, 10_000n * POS_SCALE);

  const dex = (await newAcc(P, DEX_SIZE)).publicKey;
  await send("initDex", [initDex(P, { dex, admin: funder.publicKey, mint, feeVault, decimals: 6, createFee: 0n })]);
  const { parseDex } = await import("../src/lean/parsers.js");
  const d0 = parseDex(Buffer.from((await conn.getAccountInfo(dex))!.data));
  const V: VaultAccounts = { dex, mint, vault: d0.vault };

  const oracle = Keypair.generate();
  const params: MarketParams = {
    initPrice: 100n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
    maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n,
  };
  const mkt = (await newAcc(P, MARKET_SIZE)).publicKey;
  await send("createMarket", [createMarket(P, { dex, market: mkt, mint, oracleAuth: oracle.publicKey, creator: funder.publicKey, creatorToken: fTok, feeVault, params })]);
  // Wait 1 slot before first oracle push (oracleSameSlot rejects same-slot push after market creation)
  await sleep(1500);
  let mk = await mktOf(mkt);
  console.log(`Market mark=$${U(mk.markPrice)}, maxMoveBps=${mk.maxMoveBps}`);

  // Push 1: +1 bps
  const mark0 = mk.markPrice;
  const push1 = mark0 + mark0 / 10000n;
  await send("push 1", [updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: push1 })], [oracle]);

  // Wait exactly 1 slot
  const slotAfterPush1 = await conn.getSlot("confirmed");
  console.log(`Slot after push 1: ${slotAfterPush1}`);
  let curSlot = await conn.getSlot("confirmed");
  while (curSlot <= slotAfterPush1) { await sleep(300); curSlot = await conn.getSlot("confirmed"); }
  const dt = curSlot - slotAfterPush1;
  console.log(`Current slot: ${curSlot}, dt=${dt}`);

  mk = await mktOf(mkt);
  const mark1 = mk.markPrice;
  const maxAllowedFull = (mark1 * BigInt(100)) / 10000n;   // full band: 100 bps
  const maxAllowedHalf = (mark1 * BigInt(50)) / 10000n;     // halved band: 50 bps (dt==1)
  console.log(`Mark=$${U(mark1)}, maxAllowed full=${U(maxAllowedFull)}, halved=${U(maxAllowedHalf)}`);

  // Test A: push exceeding halved band (if dt==1) — should be rejected with oracleClamp (104)
  const overPush = mark1 + maxAllowedHalf + 1000n; // exceed halved by 1000 atoms ($0.001)
  const rA = await trySim([updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: overPush })], [oracle]);
  if (rA === null) {
    console.log(`  ✗✗ Push exceeding halved band SUCCEEDED (dt=$dt)`);
    if (dt <= 1n) { console.log("  *** POTENTIAL CLAMP BYPASS ***"); process.exit(2); }
  } else {
    console.log(`  ✓ Push exceeding halved band rejected: ${typeof rA === "number" ? leanErrorName(rA) : rA} (dt=$dt)`);
  }

  // Test B: push within halved band — should succeed
  const withinPush = mark1 + maxAllowedHalf;
  const rB = await trySim([updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: withinPush })], [oracle]);
  if (rB === null) {
    console.log(`  ✓ Push within halved band SUCCEEDED (dt=$dt)`);
  } else {
    console.log(`  ✗ Push within halved band rejected: ${typeof rB === "number" ? leanErrorName(rB) : rB} (dt=$dt)`);
  }

  console.log("\nDone.");
  process.exit(0);
}
main().catch(e => { console.error(String(e).slice(0, 400)); process.exit(1); });
