/**
 * PERCOLATOR ROUND 4 — AMM LATENCY ARBITRAGE (devnet)
 * Follows exact devnet-smoke.ts pattern for PropAMM init.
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

let step = 0;
const log = (m: string) => console.log(`[${++step}] ${m}`);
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
  if (!rep.ok) console.log(`  ✗ conservation FAILED after ${tag}: ${rep.problems.join("; ")}`);
  else console.log(`  ✓ conservation OK after ${tag}`);
}

async function main() {
  await assertDevnet(conn);
  console.log("=== AMM LATENCY ARBITRAGE (devnet) ===\n");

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
  let mk = await mktOf(mkt);
  log(`Market ${mk.marketId}, mark=$${U(mk.markPrice)}, marketId=${mk.marketId}`);

  // ---- LP PropAMM vault (exact devnet-smoke pattern)
  const ctxKp = Keypair.generate();
  const ctx = ctxKp.publicKey;
  const lpPfl = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(LP)", [initPortfolio(P, { dex, portfolio: lpPfl, owner: funder.publicKey })]);
  await send("depositCollateral(LP)", [depositCollateral(P, V, { portfolio: lpPfl, depositor: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  await send("matcher.Init", [
    SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: ctx, lamports: await conn.getMinimumBalanceForRentExemption(PROP_CTX_SIZE), space: PROP_CTX_SIZE, programId: M }),
    propAmmInit(M, { ctx, owner: funder.publicKey, halfSpreadBps: 20n, impactBps: 5n, maxFillQty: 10n * POS_SCALE, allowedMarketIds: [mk.marketId] }),
  ], [ctxKp]);
  await send("SetPortfolioMatcher", [setPortfolioMatcher(P, { portfolio: lpPfl, owner: funder.publicKey, matcherCtx: ctx })]);
  const ctx0 = await ctxOf(ctx);
  log(`LP vault: halfSpread=${ctx0.halfSpreadBps}bps impact=${ctx0.impactBps}bps maxFill=${ctx0.maxFillQty}`);
  await checkConsv(dex, "setup");

  // ---- Attacker
  const atkOwner = Keypair.generate();
  const atkPfl = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(attacker)", [initPortfolio(P, { dex, portfolio: atkPfl, owner: atkOwner.publicKey })], [atkOwner]);
  await send("depositCollateral(attacker)", [depositCollateral(P, V, { portfolio: atkPfl, depositor: funder.publicKey, sourceToken: fTok, amount: 200n * POS_SCALE })]);

  // ---- Step 1: Attacker buys from vault at stale mark ($100)
  const q1 = propAmmQuote(ctx0, [{
    mode: TRADE_MODE.OPEN, takerIsLong: true, marketId: mk.marketId,
    maxQty: 1n * POS_SCALE, limitPrice: 0n,
    markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps,
  }]);
  log(`Stale quote (mark=$${U(mk.markPrice)}): buy @ $${U(q1[0].execPrice)}, fill=${q1[0].fillQty}`);

  const buyIx = tradeWithMatcher(P, {
    dex, takerPortfolio: atkPfl, taker: atkOwner.publicKey, lpPortfolio: lpPfl,
    matcherProgram: M, matcherCtx: ctx,
    legs: [{ market: mkt, mode: TRADE_MODE.OPEN, takerIsLong: true, maxQty: 1n * POS_SCALE, limitPrice: q1[0].execPrice + q1[0].execPrice / 1000n }],
  });
  await send("attacker buy", [buyIx], [atkOwner], true);
  const afterBuy = await pflOf(atkPfl);
  const buyLeg = afterBuy.legs.find((l) => l.market.equals(mkt));
  log(`Attacker bought ${buyLeg?.rawBasis} base`);

  // ---- Step 2: Keeper pushes mark up
  const newMark = mk.markPrice + mk.markPrice / 100n; // +1%
  await send("keeper push", [updateOracle(P, { market: mkt, oracleAuth: oracle.publicKey, price: newMark })], [oracle]);
  await sleep(1500);
  mk = await mktOf(mkt);
  log(`Keeper pushed mark to $${U(mk.markPrice)}`);

  // ---- Step 3: Attacker sells at new mark
  const ctx2 = await ctxOf(ctx);
  const q2 = propAmmQuote(ctx2, [{
    mode: TRADE_MODE.CLOSE, takerIsLong: true, marketId: mk.marketId,
    maxQty: 1n * POS_SCALE, limitPrice: 0n,
    markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps,
  }]);
  log(`Fresh quote (mark=$${U(mk.markPrice)}): sell @ $${U(q2[0].execPrice)}, fill=${q2[0].fillQty}`);

  const sellIx = tradeWithMatcher(P, {
    dex, takerPortfolio: atkPfl, taker: atkOwner.publicKey, lpPortfolio: lpPfl,
    matcherProgram: M, matcherCtx: ctx,
    legs: [{ market: mkt, mode: TRADE_MODE.CLOSE, takerIsLong: true, maxQty: 1n * POS_SCALE, limitPrice: q2[0].execPrice - q2[0].execPrice / 1000n }],
  });
  await send("attacker sell", [sellIx], [atkOwner], true);
  const afterSell = await pflOf(atkPfl);
  const sellLeg = afterSell.legs.find((l) => l.market.equals(mkt));
  log(`Attacker closed: ${sellLeg?.rawBasis} base remaining, posPnl=${sellLeg?.posPnl}`);

  const profit = afterSell.capital - 200n * POS_SCALE + (sellLeg?.posPnl ?? 0n);
  log(`Attacker NET PROFIT: $${U(profit)} (${Number(profit * 10000n / (200n * POS_SCALE))} bps on $200)`);

  await checkConsv(dex, "latency arbitrage");
  console.log("\nDone.");
  process.exit(0);
}
main().catch(e => { console.error(String(e).slice(0, 400)); process.exit(1); });
