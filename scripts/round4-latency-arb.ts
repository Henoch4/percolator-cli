/**
 * PERCOLATOR ROUND 4 — LATENCY ARBITRAGE ATTACK (devnet)
 *
 * Simulates spot jumping faster than the keeper can push the oracle mark.
 * The AMM/PropAMM quotes off the stale mark, allowing an attacker to buy
 * low / sell high vs real spot.
 *
 *   SOLANA_RPC_URL=<devnet> FUNDER_KEYPAIR=<path> npx tsx scripts/round4-latency-arb.ts
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_DEVNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, PROP_CTX_SIZE, POS_SCALE, TRADE_MODE,
  leanErrorName, assertDevnet,
  initDex, createMarket, updateOracle, initPortfolio, depositCollateral, trade,
  propAmmInit, propAmmUpdate, setPortfolioMatcher, tradeWithMatcher,
  deriveDexVault, parseMarket, parsePortfolio, parsePropAmmCtx,
  propAmmQuote, withLegRefresh,
  type MarketParams, type VaultAccounts,
} from "../src/lean/index.js";

const RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(RPC, "confirmed");
const P = LEAN_DEVNET.percolator;
const M = LEAN_DEVNET.matcher;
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
const pflOf = async (p: PublicKey) => parsePortfolio(Buffer.from((await conn.getAccountInfo(p))!.data));
const ctxOf = async (c: PublicKey) => parsePropAmmCtx(Buffer.from((await conn.getAccountInfo(c))!.data));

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

async function checkConsv(dex: PublicKey, tag: string) {
  const mod = await import("../src/lean/discover.js");
  const parsers = await import("../src/lean/parsers.js");
  const s = await mod.snapshotDex(conn, P, dex);
  const rep = parsers.checkDexInvariants(s.dex, s.vaultTokenBalance, s.markets.map(m => m.data), s.portfolios.map(p => p.data));
  ok(rep.ok, `conservation after "${tag}"${rep.ok ? "" : " — " + rep.problems.join("; ")}`);
}

async function main() {
  await assertDevnet(conn);
  console.log("=== PERCOLATOR ROUND 4 — LATENCY ARBITRAGE (devnet) ===\n");

  // ---- Setup: DEX + market + operator oracle
  const mint = await createMint(conn, funder, funder.publicKey, null, 6);
  const feeVault = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  const fTok = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  await mintTo(conn, funder, mint, fTok, funder, 10_000n * POS_SCALE);

  const dex = (await newAcc(P, DEX_SIZE)).publicKey;
  await send("initDex", [initDex(P, { dex, admin: funder.publicKey, mint, feeVault, decimals: 6, createFee: 0n })]);
  const dexParsed = (await import("../src/lean/parsers.js")).parseDex(Buffer.from((await conn.getAccountInfo(dex))!.data));
  const V: VaultAccounts = { dex, mint, vault: dexParsed.vault };

  const oracle = Keypair.generate();
  const params: MarketParams = {
    initPrice: 100n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n, warmupSlots: 0n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
    maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n,
  };
  const mkt = (await newAcc(P, MARKET_SIZE)).publicKey;
  await send("createMarket", [createMarket(P, { dex, market: mkt, mint, oracleAuth: oracle.publicKey, creator: funder.publicKey, creatorToken: fTok, feeVault, params })]);
  const mk = await mktOf(mkt);
  console.log(`Market ${mk.marketId} created, mark=$${U(mk.markPrice)}, maxMoveBps=${mk.maxMoveBps}`);
  console.log(`  marketId = ${mk.marketId} (type: ${typeof mk.marketId})`);

  // ---- LP: PropAMM vault quoting this market
  const ctxKp = Keypair.generate();
  const ctx = ctxKp.publicKey;
  const lpOwner = Keypair.generate();
  const lpPfl = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(LP)", [initPortfolio(P, { dex, portfolio: lpPfl, owner: lpOwner.publicKey })], [lpOwner]);
  await send("depositCollateral(LP)", [depositCollateral(P, V, { portfolio: lpPfl, depositor: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  await send("matcher.Init", [
    SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: ctx, lamports: await conn.getMinimumBalanceForRentExemption(PROP_CTX_SIZE), space: PROP_CTX_SIZE, programId: M }),
    propAmmInit(M, { ctx, owner: funder.publicKey, halfSpreadBps: 20n, impactBps: 5n, maxFillQty: 10n * POS_SCALE, allowedMarketIds: [mk.marketId] }),
  ], [ctxKp]);
  await send("SetPortfolioMatcher", [setPortfolioMatcher(P, { portfolio: lpPfl, owner: funder.publicKey, matcherCtx: ctx })]);
  const ctx0 = await ctxOf(ctx);
  console.log(`LP vault: halfSpread=${ctx0.halfSpreadBps}bps impact=${ctx0.impactBps}bps maxFill=${ctx0.maxFillQty}`);

  await checkConsv(dex, "setup");

  // =====================================================================
  // ATTACK: Latency arbitrage
  // Scenario: oracle mark is stale at $100. "Real spot" jumps to $110 (we don't update mark).
  // The PropAMM quotes off stale mark=$100 with halfSpread=20bps.
  // Attacker buys from vault at ask ≈ $100 * 1.002 = $100.20.
  // Then keeper pushes mark to $101 (1% step, maxMoveBps=100).
  // Attacker sells to vault at bid ≈ $101 * 0.998 = $100.80.
  // Profit ≈ $0.60 per BTC (0.6%).
  // =====================================================================
  console.log("\n== Latency arbitrage: stale mark exploit ==");

  const markStale = mk.markPrice; // $100
  const realSpotJump = markStale + markStale / 10n; // $110 (10% jump, simulated)

  // Attacker portfolio
  const atkOwner = Keypair.generate();
  const atkPfl = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(attacker)", [initPortfolio(P, { dex, portfolio: atkPfl, owner: atkOwner.publicKey })], [atkOwner]);
  await send("depositCollateral(attacker)", [depositCollateral(P, V, { portfolio: atkPfl, depositor: funder.publicKey, sourceToken: fTok, amount: 200n * POS_SCALE })]);

  // Step 1: Attacker buys from the vault at STALE mark ($100)
  const quoteLeg = {
    mode: TRADE_MODE.OPEN, takerIsLong: true, marketId: mk.marketId,
    maxQty: 1n * POS_SCALE, limitPrice: 0n,
    markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps,
  };
  const q1 = propAmmQuote(ctx0, [quoteLeg]);
  console.log(`\nStale quote (mark=$${U(mk.markPrice)}): buy execPrice=$${U(q1[0].execPrice)}, fillQty=${q1[0].fillQty}`);
  console.log(`  Real spot (simulated) = $${U(realSpotJump)}, gap = ${Number((realSpotJump - mk.markPrice) * 10000n / mk.markPrice)} bps`);

  // Execute the buy against the vault
  const buyIx = tradeWithMatcher(P, {
    dex, takerPortfolio: atkPfl, taker: atkOwner.publicKey, lpPortfolio: lpPfl,
    matcherProgram: M, matcherCtx: ctx,
    legs: [{ market: mkt, mode: TRADE_MODE.OPEN, takerIsLong: true, maxQty: 1n * POS_SCALE, limitPrice: q1[0].execPrice + q1[0].execPrice / 1000n }],
  });
  await send("attacker buy", [buyIx], [atkOwner], true);
  const atkPflAfterBuy = await pflOf(atkPfl);
  const buyLeg = atkPflAfterBuy.legs.find((l) => l.market.equals(mkt));
  console.log(`  Attacker bought: ${buyLeg?.rawBasis} base, entryK=${buyLeg?.entryK}`);

  // Step 2: Keeper pushes mark toward real spot (1% step = $1, mark goes 100 -> 101)
  const newMark = markStale + markStale / 100n; // $101
  await send("keeper push", [updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: newMark })], [oracle]);
  await sleep(1000);
  const mk2 = await mktOf(mkt);
  console.log(`\nKeeper pushed mark: $${U(mk2.markPrice)}`);

  // Step 3: Attacker sells to the vault at the NEW mark ($101)
  const ctx2 = await ctxOf(ctx);
  const quoteLeg2 = {
    mode: TRADE_MODE.CLOSE, takerIsLong: true, marketId: mk2.marketId,
    maxQty: 1n * POS_SCALE, limitPrice: 0n,
    markPrice: mk2.markPrice, maxMoveBps: mk2.maxMoveBps,
  };
  const q2 = propAmmQuote(ctx2, [quoteLeg2]);
  console.log(`Fresh quote (mark=$${U(mk2.markPrice)}): sell execPrice=$${U(q2[0].execPrice)}, fillQty=${q2[0].fillQty}`);

  // Execute the sell (close) against the vault
  const sellIx = tradeWithMatcher(P, {
    dex, takerPortfolio: atkPfl, taker: atkOwner.publicKey, lpPortfolio: lpPfl,
    matcherProgram: M, matcherCtx: ctx,
    legs: [{ market: mkt, mode: TRADE_MODE.CLOSE, takerIsLong: true, maxQty: 1n * POS_SCALE, limitPrice: q2[0].execPrice - q2[0].execPrice / 1000n }],
  });
  await send("attacker sell", [sellIx], [atkOwner], true);
  const atkPflAfterSell = await pflOf(atkPfl);
  const sellLeg = atkPflAfterSell.legs.find((l) => l.market.equals(mkt));
  console.log(`  Attacker closed: ${sellLeg?.rawBasis} base remaining, posPnl=${sellLeg?.posPnl}`);

  // Measure attacker profit
  const atkCapitalBefore = 200n * POS_SCALE;
  const atkCapitalAfter = atkPflAfterSell.capital;
  const profit = atkCapitalAfter - atkCapitalBefore + (sellLeg?.posPnl ?? 0n);
  console.log(`\n  Attacker capital: $${U(atkCapitalBefore)} -> $${U(atkCapitalAfter)}`);
  console.log(`  Attacker posPnl on close: $${U(sellLeg?.posPnl ?? 0n)}`);
  console.log(`  Attacker NET PROFIT: $${U(profit)} (${Number(profit * 10000n / (200n * POS_SCALE))} bps on $200 capital)`);

  await checkConsv(dex, "latency arbitrage");

  // =====================================================================
  // Summary
  // =====================================================================
  const sec = fail.filter(f => f.startsWith("SECURITY")).length;
  console.log(`\n${pass} checks passed, ${fail.length} failed (${sec} security breaches)`);
  if (profit > 0n) {
    console.log(`\nLATENCY ARBITRAGE PROFITABLE: $${U(profit)} extracted from the vault via stale-quote arbitrage.`);
  }
  if (sec > 0) { console.log("SECURITY BREACHES:\n  " + fail.filter(f => f.startsWith("SECURITY")).join("\n  ")); process.exit(2); }
  if (fail.length > 0) { console.log("REVIEW:\n  " + fail.filter(f => !f.startsWith("SECURITY")).join("\n  ")); process.exit(1); }
  console.log("ALL CHECKS PASSED.");
  process.exit(0);
}
main().catch(e => { console.error(String(e).slice(0, 600)); process.exit(1); });
