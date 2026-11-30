/**
 * PERCOLATOR ROUND 4 — DEFICIT MODE HUNT (devnet)
 *
 * 1. Open Long50/Short50 @ $100
 * 2. Crash oracle to $10 (long bankrupt)
 * 3. Liquidate the bankrupt long -> creates deficit/shortfall
 * 4. After liquidation, new opens should be rejected (115 adlHaircutActive)
 * 5. Check conservation throughout
 *
 *   SOLANA_RPC_URL=<devnet> FUNDER_KEYPAIR=<path> npx tsx scripts/round4-deficit-hunt.ts
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_DEVNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, POS_SCALE, TRADE_MODE,
  leanErrorName, assertDevnet,
  initDex, createMarket, updateOracle, initPortfolio, depositCollateral, trade,
  depositInsurance, liquidate,
  deriveDexVault, parseMarket, parsePortfolio,
  type MarketParams, type VaultAccounts,
} from "../src/lean/index.js";

const RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(RPC, "confirmed");
const P = LEAN_DEVNET.percolator;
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
const pflOf = async (p: PublicKey) => parsePortfolio(Buffer.from((await conn.getAccountInfo(p))!.data));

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
  console.log("=== DEFICIT MODE HUNT (devnet) ===\n");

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
  const params: MarketParams = {
    initPrice: 100n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n, warmupSlots: 0n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
    maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n,
  };
  const mkt = (await newAcc(P, MARKET_SIZE)).publicKey;
  await send("createMarket", [createMarket(P, { dex, market: mkt, mint, oracleAuth: oracle.publicKey, creator: funder.publicKey, creatorToken: fTok, feeVault, params })]);
  // Wait one slot before first oracle push (oracleSameSlot rejects same-slot)
  await sleep(1500);
  const ins = (await newAcc(P, INS_RECEIPT_SIZE)).publicKey;
  await send("depositInsurance", [depositInsurance(P, V, { market: mkt, receipt: ins, lp: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  let mk = await mktOf(mkt);
  console.log(`Market ${mk.marketId}, mark=$${U(mk.markPrice)}, insurance=$${U(mk.insurance)}`);

  const oL = Keypair.generate(), oS = Keypair.generate();
  const pL = (await newAcc(P, PORTFOLIO_SIZE)).publicKey, pS = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(L)", [initPortfolio(P, { dex, portfolio: pL, owner: oL.publicKey })], [oL]);
  await send("initPortfolio(S)", [initPortfolio(P, { dex, portfolio: pS, owner: oS.publicKey })], [oS]);
  await send("deposit(L)", [depositCollateral(P, V, { portfolio: pL, depositor: funder.publicKey, sourceToken: fTok, amount: 60n * POS_SCALE })]);
  await send("deposit(S)", [depositCollateral(P, V, { portfolio: pS, depositor: funder.publicKey, sourceToken: fTok, amount: 60n * POS_SCALE })]);
  await send("trade(open)", [trade(P, { dex, market: mkt, longPortfolio: pL, longOwner: oL.publicKey, shortPortfolio: pS, shortOwner: oS.publicKey, mode: TRADE_MODE.OPEN, qty: 5n * POS_SCALE })], [oL, oS]);
  console.log(`Opened Long5/Short5 @ $100 (notional $500, IM $50 each, capital $60)`);

  await checkConsv(dex, "setup");

  // =====================================================================
  // Crash oracle to bankrupt the long side
  // Long 50 at $100, drop to $10: loss = 50 * (100-10) = 4500 E6 = $4.50 > $100 capital
  // maxMoveBps=100 (1%/step), need ~9 steps
  // =====================================================================
  console.log("\n== Crashing oracle to bankrupt long ==");
  let price = mk.markPrice;
  let crashed = false;
  let lastSlot = await conn.getSlot("confirmed");
  for (let step = 0; step < 30; step++) {
    price = price - price / 100n; // -1% per step (maxMoveBps limit)
    let curSlot = await conn.getSlot("confirmed");
    while (curSlot <= lastSlot) { await sleep(300); curSlot = await conn.getSlot("confirmed"); }
    lastSlot = curSlot;
    try {
      await send(`oracle step ${step}`, [updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price })], [oracle]);
    } catch (e) {
      console.log(`  Oracle push stopped at step ${step}: ${String(e).slice(0, 80)}`);
      break;
    }
    await sleep(300);
    mk = await mktOf(mkt);
    console.log(`  Step ${step}: mark=$${U(mk.markPrice)}`);
    if (Number(mk.markPrice) < 20n * POS_SCALE) { crashed = true; break; }
  }
  mk = await mktOf(mkt);
  console.log(`Final mark: $${U(mk.markPrice)}, oiLong=${mk.oiLong}, oiShort=${mk.oiShort}`);

  // =====================================================================
  // Liquidate the bankrupt long
  // =====================================================================
  console.log("\n== Liquidating bankrupt long ==");
  const liqCode = await trySim([liquidate(P, V, { market: mkt, portfolio: pL, liquidatorToken: fTok })], []);
  console.log(`  Liquidate: ${liqCode === null ? "SUCCEEDED" : leanErrorName(typeof liqCode === "number" ? liqCode : -1)}`);

  if (liqCode === null) {
    await send("liquidate(long)", [liquidate(P, V, { market: mkt, portfolio: pL, liquidatorToken: fTok })]);
    console.log("  Liquidation executed");
  } else {
    console.log("  Liquidation rejected — long may not be bankrupt yet");
  }

  await sleep(1000);
  mk = await mktOf(mkt);
  const pLAfter = await pflOf(pL);
  const pSAfter = await pflOf(pS);
  console.log(`  Market: insurance=$${U(mk.insurance)}, insFronted=$${U(mk.insFronted)}, oiLong=${mk.oiLong}, oiShort=${mk.oiShort}`);
  console.log(`  Long portfolio: capital=$${U(pLAfter.capital)}, lockedMm=$${U(pLAfter.totalLockedMm)}, legs=${pLAfter.legs.length}`);
  console.log(`  Short portfolio: capital=$${U(pSAfter.capital)}, lockedMm=$${U(pSAfter.totalLockedMm)}, legs=${pSAfter.legs.length}`);

  await checkConsv(dex, "after liquidation");

  // =====================================================================
  // Try to open new position after deficit (should be 115 adlHaircutActive)
  // =====================================================================
  console.log("\n== Testing deficit mode: open new position ==");
  const pNew = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(new)", [initPortfolio(P, { dex, portfolio: pNew, owner: funder.publicKey })]);
  await send("deposit(new)", [depositCollateral(P, V, { portfolio: pNew, depositor: funder.publicKey, sourceToken: fTok, amount: 10n * POS_SCALE })]);

  await attack("open new position after deficit (expect 115)",
    [trade(P, { dex, market: mkt, longPortfolio: pNew, longOwner: funder.publicKey, shortPortfolio: pS, shortOwner: oS.publicKey, mode: TRADE_MODE.OPEN, qty: 1n * POS_SCALE })], [funder, oS], 115);

  // Also try to open on the short side
  await attack("open new position short after deficit (expect 115)",
    [trade(P, { dex, market: mkt, longPortfolio: pS, longOwner: oS.publicKey, shortPortfolio: pNew, shortOwner: funder.publicKey, mode: TRADE_MODE.OPEN, qty: 1n * POS_SCALE })], [oS, funder], 115);

  await checkConsv(dex, "deficit open attempts");

  // =====================================================================
  // Oracle clamp via SIMULATION (no slot timing needed)
  // =====================================================================
  console.log("\n== Oracle clamp test (simulation) ==");
  const markNow = (await mktOf(mkt)).markPrice;
  const maxAllowedFull = (markNow * BigInt(100)) / 10000n;
  console.log(`  Current mark: $${U(markNow)}, maxAllowed (100bps): $${U(maxAllowedFull)}`);

  // Single push within band — should succeed
  const withinPush = markNow + maxAllowedFull / 2n; // +0.5% within band
  const rSingle = await trySim([updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: withinPush })], [oracle]);
  if (rSingle === null) {
    console.log(`  ✓ Single push within band SUCCEEDED`);
  } else {
    console.log(`  ✗ Single push within band rejected: ${typeof rSingle === "number" ? leanErrorName(rSingle) : rSingle}`);
  }

  // Double push in same tx: +0.5% then +1% (second exceeds halved band for dt==1)
  const rDouble = await trySim([
    updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: markNow + maxAllowedFull / 2n }),
    updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: markNow + maxAllowedFull }),
  ], [oracle]);
  if (rDouble === null) {
    console.log(`  ✗✗ Double-push where 2nd exceeds halved band SUCCEEDED — potential clamp bypass!`);
    fail.push("SECURITY: oracle dt==1 clamp bypass");
  } else {
    console.log(`  ✓ Double-push (2nd exceeds halved band) rejected: ${typeof rDouble === "number" ? leanErrorName(rDouble) : rDouble}`);
  }

  await checkConsv(dex, "oracle clamp sim");

  // =====================================================================
  // Summary
  // =====================================================================
  const sec = fail.filter(f => f.startsWith("SECURITY")).length;
  console.log(`\n${pass} checks passed, ${fail.length} failed (${sec} security breaches)`);
  if (sec > 0) { console.log("SECURITY BREACHES:\n  " + fail.filter(f => f.startsWith("SECURITY")).join("\n  ")); process.exit(2); }
  if (fail.length > 0) { console.log("REVIEW:\n  " + fail.filter(f => !f.startsWith("SECURITY")).join("\n  ")); process.exit(1); }
  console.log("ALL CHECKS PASSED — deficit mode and oracle clamp both hold.");
  process.exit(0);
}
main().catch(e => { console.error(String(e).slice(0, 500)); process.exit(1); });
