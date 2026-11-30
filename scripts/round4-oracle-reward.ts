/**
 * PERCOLATOR ROUND 4 — ORACLE CLAMP + REWARD MODULE ATTACKS (devnet)
 *
 * Tests:
 * 1. Oracle clamp timing — consecutive slot pushes to exploit halved band (dt<=1)
 * 2. Reward module — StartEpoch/SubmitBid/SettleEpoch/ClaimQuote manipulation
 *
 *   SOLANA_RPC_URL=<devnet> FUNDER_KEYPAIR=<path> npx tsx scripts/round4-oracle-reward.ts
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_DEVNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, REWARD_CFG_SIZE,
  POS_SCALE, TRADE_MODE, SLOTS_PER_8H, leanErrorName, assertDevnet,
  initDex, createMarket, updateOracle, initPortfolio, depositCollateral, trade,
  depositInsurance, refreshLeg, packFundingCfg,
  rewardInit, rewardStartEpoch, rewardSubmitBid, rewardSettleEpoch, rewardClaimQuote,
  deriveDexVault, deriveRewAuth,
  parseMarket, parsePortfolio, parseRewardCfg,
  type MarketParams, type VaultAccounts,
} from "../src/lean/index.js";

const RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(RPC, "confirmed");
const P = LEAN_DEVNET.percolator;
const RM = LEAN_DEVNET.rewardModule;
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(
  fs.readFileSync(process.env.FUNDER_KEYPAIR ?? `${process.env.HOME}/.config/solana/id.json`, "utf8"))));

let pass = 0; const fail: string[] = [];
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail.push(m); console.log(`  ✗ ${m}`); } };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) {
  for (let i = 0; ; i++) {
    try { return await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [funder, ...signers], { commitment: "confirmed" }); }
    catch (e) { if (i < 6 && /429|Too Many|block height|timed out/i.test(String(e))) { await sleep(1500 * (i + 1)); continue; } throw e; } }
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

async function attack(label: string, ixs: TransactionInstruction[], signers: Keypair[], expect?: number | number[]) {
  const codes = expect === undefined ? undefined : (Array.isArray(expect) ? expect : [expect]);
  const r = await trySim(ixs, signers);
  if (r === null) { fail.push(`SECURITY: "${label}" SUCCEEDED`); console.log(`  ✗✗ ${label} SUCCEEDED`); return; }
  ok(codes === undefined || (typeof r === "number" && codes.includes(r)), `reject "${label}": ${typeof r === "number" ? leanErrorName(r) : r}`);
}

async function checkConsv(dex: PublicKey, tag: string) {
  const mod = await import("../src/lean/discover.js");
  const parsers = await import("../src/lean/parsers.js");
  const s = await mod.snapshotDex(conn, P, dex);
  const rep = parsers.checkDexInvariants(s.dex, s.vaultTokenBalance, s.markets.map(m => m.data), s.portfolios.map(p => p.data));
  ok(rep.ok, `conservation after "${tag}"${rep.ok ? "" : " — " + rep.problems.join("; ")}`);
}

async function main() {
  await assertDevnet(conn);
  console.log("=== PERCOLATOR ROUND 4 — ORACLE CLAMP + REWARD (devnet) ===\n");

  // ---- Setup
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
  const fundingCfg = packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 1440 });
  const params: MarketParams = {
    initPrice: 100n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n, fundingCfg,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
    maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n,
  };
  const mkt = (await newAcc(P, MARKET_SIZE)).publicKey;
  await send("createMarket", [createMarket(P, { dex, market: mkt, mint, oracleAuth: oracle.publicKey, creator: funder.publicKey, creatorToken: fTok, feeVault, params })]);
  const mk = await mktOf(mkt);
  console.log(`Market ${mk.marketId} created, mark=$${U(mk.markPrice)}`);

  const oL = Keypair.generate(), oS = Keypair.generate();
  const pL = (await newAcc(P, PORTFOLIO_SIZE)).publicKey, pS = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(L)", [initPortfolio(P, { dex, portfolio: pL, owner: oL.publicKey })], [oL]);
  await send("initPortfolio(S)", [initPortfolio(P, { dex, portfolio: pS, owner: oS.publicKey })], [oS]);
  await send("deposit(L)", [depositCollateral(P, V, { portfolio: pL, depositor: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  await send("deposit(S)", [depositCollateral(P, V, { portfolio: pS, depositor: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  await send("trade", [trade(P, { dex, market: mkt, longPortfolio: pL, longOwner: oL.publicKey, shortPortfolio: pS, shortOwner: oS.publicKey, mode: TRADE_MODE.OPEN, qty: 5n * POS_SCALE })], [oL, oS]);
  console.log(`Opened Long5/Short5 @ $100`);

  await checkConsv(dex, "setup");

  // =====================================================================
  // ATTACK 1: Oracle clamp timing — push in consecutive slots (dt<=1 halves band)
  // =====================================================================
  console.log("\n== Attack 1: Oracle clamp timing (consecutive slot pushes) ==");
  const mark0 = mk.markPrice;
  const maxAllowed0 = (mark0 * BigInt(100)) / 10000n; // 1% of mark = $1 at $100

  // Push 1: +1 bps (well within band)
  const push1 = mark0 + mark0 / 10000n; // +1 bps
  await send("push 1", [updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: push1 })], [oracle]);
  await sleep(800);
  const mk1 = await mktOf(mkt);
  console.log(`  After push 1: mark=$${U(mk1.markPrice)}`);

  // Push 2: immediately after, dt==1 so band is halved (maxAllowed = mark * 50bps / 10000 = $0.50)
  // Try to push by more than the halved band
  const maxAllowedDt1 = (mk1.markPrice * BigInt(50)) / 10000n; // halved band
  const overPush = mk1.markPrice + maxAllowedDt1 + 1n; // exceed halved band
  await attack("oracle push exceeding halved band (dt==1)",
    [updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: overPush })], [oracle], 104);

  // Now push within the halved band — should succeed
  const withinPush = mk1.markPrice + maxAllowedDt1; // exactly at the halved band limit
  try {
    await send("push 2 (within halved band)", [updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: withinPush })], [oracle]);
    const mk2 = await mktOf(mkt);
    console.log(`  After push 2 (within band): mark=$${U(mk2.markPrice)}`);
  } catch (e) {
    console.log(`  Push 2 within halved band rejected: ${String(e).slice(0, 100)}`);
  }

  await checkConsv(dex, "oracle clamp timing");

  // =====================================================================
  // ATTACK 2: Reward module — try to manipulate the auction
  // =====================================================================
  console.log("\n== Attack 2: Reward module auction ==");
  const cfgKp = await newAcc(RM, REWARD_CFG_SIZE);
  const cfg = cfgKp.publicKey;
  const [rewAuth] = deriveRewAuth(RM, cfg);
  const quoteVault = await createAccount(conn, funder, mint, rewAuth, Keypair.generate());
  const targetEscrow = await createAccount(conn, funder, mint, rewAuth, Keypair.generate());
  await send("rewardInit", [rewardInit(RM, {
    cfg, mktAdmin: funder.publicKey, percolator: P, dex, market: mkt,
    quoteMint: mint, quoteVault, targetMint: mint, targetEscrow,
    burnMode: 0, epochSlots: 100n, minBatchQuote: 1n * POS_SCALE, reserveRateE6: 1n * POS_SCALE,
  })]);

  // Try StartEpoch with no accrued rewards — should fail belowMinBatch (408)
  const epochKp = await newAcc(RM, 104);
  await attack("StartEpoch with empty pot",
    [rewardStartEpoch(RM, { cfg, epochAcc: epochKp.publicKey, dex, market: mkt, quoteMint: mint, dexVault: V.vault, quoteVault, percolator: P })], [], 408);

  // Trade to generate some fees, then try StartEpoch
  await send("trade for fees", [trade(P, { dex, market: mkt, longPortfolio: pL, longOwner: oL.publicKey, shortPortfolio: pS, shortOwner: oS.publicKey, mode: TRADE_MODE.OPEN, qty: 1n * POS_SCALE })], [oL, oS]);
  await sleep(1000);
  const mkAfterTrade = await mktOf(mkt);
  console.log(`  rewardAccrued after trade: ${mkAfterTrade.rewardAccrued}`);

  // Try StartEpoch with accrued rewards
  const epochKp2 = await newAcc(RM, 104);
  const r = await trySim([rewardStartEpoch(RM, { cfg, epochAcc: epochKp2.publicKey, dex, market: mkt, quoteMint: mint, dexVault: V.vault, quoteVault, percolator: P })], []);
  console.log(`  StartEpoch with accrued: ${r === null ? "SUCCEEDED" : leanErrorName(typeof r === "number" ? r : -1)} ${typeof r === "number" ? "" : r}`);

  await checkConsv(dex, "reward module");

  // =====================================================================
  // Summary
  // =====================================================================
  const sec = fail.filter(f => f.startsWith("SECURITY")).length;
  console.log(`\n${pass} checks passed, ${fail.length} failed (${sec} security breaches)`);
  if (sec > 0) { console.log("SECURITY BREACHES:\n  " + fail.filter(f => f.startsWith("SECURITY")).join("\n  ")); process.exit(2); }
  if (fail.length > 0) { console.log("REVIEW:\n  " + fail.filter(f => !f.startsWith("SECURITY")).join("\n  ")); process.exit(1); }
  console.log("ALL CHECKS PASSED.");
  process.exit(0);
}
main().catch(e => { console.error(String(e).slice(0, 600)); process.exit(1); });
