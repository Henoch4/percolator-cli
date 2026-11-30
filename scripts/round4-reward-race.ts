/**
 * PERCOLATOR ROUND 4 — REWARD MODULE AUCTION RACE (devnet)
 *
 * Full StartEpoch -> SubmitBid -> SettleEpoch -> ClaimQuote flow.
 * Mirrors _lean-r3-reward-bid.ts patterns (targetMint = wSOL).
 *
 *   SOLANA_RPC_URL=<devnet> FUNDER_KEYPAIR=<path> npx tsx scripts/round4-reward-race.ts
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createMint, createAccount, mintTo, getAccount, NATIVE_MINT, createSyncNativeInstruction } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_DEVNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, REWARD_CFG_SIZE, EPOCH_SIZE, BIDDER_SIZE,
  POS_SCALE, TRADE_MODE, leanErrorName, assertDevnet,
  initDex, createMarket, updateOracle, initPortfolio, depositCollateral, trade,
  packFundingCfg,
  rewardInit, rewardStartEpoch, rewardSubmitBid, rewardSettleEpoch, rewardClaimQuote,
  deriveRewAuth,
  deriveDexVault, parseMarket, parseRewardCfg,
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
  console.log("=== REWARD MODULE AUCTION RACE (devnet) ===\n");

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
  const cfgKp = await newAcc(RM, REWARD_CFG_SIZE);
  const cfg = cfgKp.publicKey;
  const [rewAuth] = deriveRewAuth(RM, cfg);
  const params: MarketParams = {
    initPrice: 100n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n, fundingCfg,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
    maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n,
    rewardBps: 10000n, rewardRecipient: rewAuth,
  };
  const quoteVault = await createAccount(conn, funder, mint, rewAuth, Keypair.generate());
  const targetEscrow = await createAccount(conn, funder, NATIVE_MINT, rewAuth, Keypair.generate());
  const mkt = (await newAcc(P, MARKET_SIZE)).publicKey;
  await send("createMarket(reward)", [createMarket(P, { dex, market: mkt, mint, oracleAuth: oracle.publicKey, creator: funder.publicKey, creatorToken: fTok, feeVault, params })]);
  await send("rewardInit", [rewardInit(RM, {
    cfg, mktAdmin: funder.publicKey, percolator: P, dex, market: mkt,
    quoteMint: mint, quoteVault, targetMint: NATIVE_MINT, targetEscrow,
    burnMode: 0, epochSlots: 100n, minBatchQuote: 1n * POS_SCALE, reserveRateE6: 1n * POS_SCALE,
  })]);
  console.log(`Reward cfg: ${cfg.toBase58().slice(0,8)}…  auth: ${rewAuth.toBase58().slice(0,8)}…`);

  // ---- Generate fees via trades
  const oL = Keypair.generate(), oS = Keypair.generate();
  const pL = (await newAcc(P, PORTFOLIO_SIZE)).publicKey, pS = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(L)", [initPortfolio(P, { dex, portfolio: pL, owner: oL.publicKey })], [oL]);
  await send("initPortfolio(S)", [initPortfolio(P, { dex, portfolio: pS, owner: oS.publicKey })], [oS]);
  await send("deposit(L)", [depositCollateral(P, V, { portfolio: pL, depositor: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  await send("deposit(S)", [depositCollateral(P, V, { portfolio: pS, depositor: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  for (let i = 0; i < 6; i++) {
    await send(`trade fee ${i}`, [trade(P, { dex, market: mkt, longPortfolio: pL, longOwner: oL.publicKey, shortPortfolio: pS, shortOwner: oS.publicKey, mode: TRADE_MODE.OPEN, qty: 5n * POS_SCALE })], [oL, oS]);
  }
  await sleep(1500);
  const mk = await mktOf(mkt);
  console.log(`After 6 trades: rewardAccrued=$${U(mk.rewardAccrued)}`);

  // ---- StartEpoch
  const epochKp = await newAcc(RM, EPOCH_SIZE);
  await send("StartEpoch", [rewardStartEpoch(RM, {
    cfg, epochAcc: epochKp.publicKey, dex, market: mkt, quoteMint: mint, dexVault: V.vault, quoteVault, percolator: P,
  })]);
  const rcfg = parseRewardCfg(Buffer.from((await conn.getAccountInfo(cfg))!.data));
  console.log(`Epoch started: epochId=${rcfg.activeEpochId}, activeQuote=${rcfg.activeQuote}`);

  // ---- SubmitBid
  const bidReceipt = Keypair.generate();
  const bidAmount = 10n * POS_SCALE;
  const wsolAta = Keypair.generate();
  const wsolRent = await conn.getMinimumBalanceForRentExemption(165);
  await send("create + wrap SOL", [
    SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: wsolAta.publicKey, lamports: wsolRent + Number(bidAmount), space: 165, programId: NATIVE_MINT }),
    createSyncNativeInstruction(wsolAta.publicKey),
  ], [wsolAta]);
  console.log(`wrapped ${bidAmount} lamports to wSOL`);
  await send("SubmitBid", [rewardSubmitBid(RM, {
    cfg, epochAcc: epochKp.publicKey, bidReceipt: bidReceipt.publicKey, bidder: funder.publicKey,
    bidderTargetTok: wsolAta, targetEscrow, targetMint: NATIVE_MINT, amount: bidAmount,
  })], [bidReceipt]);
  console.log(`Bid submitted: ${bidAmount} atoms`);

  // ---- Try SettleEpoch before endSlot (should fail epochNotEnded 410)
  await attack("SettleEpoch before endSlot (expect 410)", [rewardSettleEpoch(RM, {
    cfg, epochAcc: epochKp.publicKey, targetEscrow, targetMint: NATIVE_MINT, burnMode: 0,
  })], [], 410);

  // ---- Wait for epoch to end (100 slots)
  console.log("Waiting for epoch to end (~100 slots)...");
  const startSlot = await conn.getSlot("confirmed");
  let slotsWaited = 0;
  while (slotsWaited < 160) {
    await sleep(800);
    const cur = await conn.getSlot("confirmed");
    slotsWaited = Number(cur - startSlot);
    if (slotsWaited % 20 === 0) console.log(`  waited ${slotsWaited} slots`);
  }
  console.log(`Waited ${slotsWaited} slots`);

  // ---- SettleEpoch
  await send("SettleEpoch", [rewardSettleEpoch(RM, {
    cfg, epochAcc: epochKp.publicKey, targetEscrow, targetMint: NATIVE_MINT, burnMode: 0,
  })]);
  const rcfg2 = parseRewardCfg(Buffer.from((await conn.getAccountInfo(cfg))!.data));
  console.log(`After settle: activeQuote=${rcfg2.activeQuote}, rollover=${rcfg2.rolloverQuote}`);

  // ---- ClaimQuote
  const usdcAta = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  await mintTo(conn, funder, mint, usdcAta, funder, 1000n * POS_SCALE);
  await send("ClaimQuote", [rewardClaimQuote(RM, {
    cfg, epochAcc: epochKp.publicKey, bidReceipt: bidReceipt.publicKey, bidder: funder.publicKey,
    quoteVault, bidderQuoteTok: usdcAta, quoteMint: mint,
  })]);
  console.log(`Claim executed`);

  await checkConsv(dex, "reward auction race");

  // ---- Summary
  const sec = fail.filter(f => f.startsWith("SECURITY")).length;
  console.log(`\n${pass} checks passed, ${fail.length} failed (${sec} security breaches)`);
  if (sec > 0) { console.log("SECURITY BREACHES:\n  " + fail.filter(f => f.startsWith("SECURITY")).join("\n  ")); process.exit(2); }
  if (fail.length > 0) { console.log("REVIEW:\n  " + fail.filter(f => !f.startsWith("SECURITY")).join("\n  ")); process.exit(1); }
  console.log("ALL CHECKS PASSED — reward auction flow works correctly.");
  process.exit(0);
}
main().catch(e => { console.error(String(e).slice(0, 500)); process.exit(1); });
