/**
 * PERCOLATOR ROUND 4 — REWARD MODULE TEST (devnet)
 * Creates market with rewardBps>0 and rewardRecipient=rewAuth, then tests rewardInit.
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_DEVNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, REWARD_CFG_SIZE,
  POS_SCALE, TRADE_MODE, leanErrorName, assertDevnet,
  initDex, createMarket, updateOracle, initPortfolio, depositCollateral, trade,
  depositInsurance, refreshLeg, packFundingCfg,
  rewardInit, rewardStartEpoch, deriveRewAuth,
  deriveDexVault, parseMarket,
  type MarketParams, type VaultAccounts,
} from "../src/lean/index.js";

const RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(RPC, "confirmed");
const P = LEAN_DEVNET.percolator;
const RM = LEAN_DEVNET.rewardModule;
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

async function main() {
  await assertDevnet(conn);
  console.log("=== REWARD MODULE TEST (devnet) ===\n");

  const mint = await createMint(conn, funder, funder.publicKey, null, 6);
  const feeVault = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  const fTok = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  await mintTo(conn, funder, mint, fTok, funder, 10_000n * POS_SCALE);

  const dex = (await newAcc(P, DEX_SIZE)).publicKey;
  await send("initDex", [initDex(P, { dex, admin: funder.publicKey, mint, feeVault, decimals: 6, createFee: 0n })]);
  const { parseDex } = await import("../src/lean/parsers.js");
  const d0 = parseDex(Buffer.from((await conn.getAccountInfo(dex))!.data));
  const V: VaultAccounts = { dex, mint, vault: d0.vault };

  // 1. Create reward cfg FIRST
  const cfgKp = await newAcc(RM, REWARD_CFG_SIZE);
  const cfg = cfgKp.publicKey;
  const [rewAuth] = deriveRewAuth(RM, cfg);
  console.log(`Reward cfg: ${cfg.toBase58().slice(0,8)}...`);
  console.log(`Reward auth PDA: ${rewAuth.toBase58().slice(0,8)}...`);

  // 2. Create market WITH rewardBps>0 and rewardRecipient=rewAuth
  const oracle = Keypair.generate();
  const fundingCfg = packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 1440 });
  const params: MarketParams = {
    initPrice: 100n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n, fundingCfg,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
    maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n,
    rewardBps: 10000n, rewardRecipient: rewAuth,  // 100% of fees to reward module
  };
  const mkt = (await newAcc(P, MARKET_SIZE)).publicKey;
  await send("createMarket(reward)", [createMarket(P, { dex, market: mkt, mint, oracleAuth: oracle.publicKey, creator: funder.publicKey, creatorToken: fTok, feeVault, params })]);
  const mk = await parseMarket(Buffer.from((await conn.getAccountInfo(mkt))!.data));
  console.log(`Market rewardBps=${mk.rewardBps}, rewardRecipient=${mk.rewardRecipient.toBase58().slice(0,8)}...`);
  console.log(`  rewardRecipient == rewAuth: ${mk.rewardRecipient.equals(rewAuth)}`);

  // 3. Create reward token accounts
  const quoteVault = await createAccount(conn, funder, mint, rewAuth, Keypair.generate());
  const targetEscrow = await createAccount(conn, funder, mint, rewAuth, Keypair.generate());

  // 4. rewardInit
  await send("rewardInit", [rewardInit(RM, {
    cfg, mktAdmin: funder.publicKey, percolator: P, dex, market: mkt,
    quoteMint: mint, quoteVault, targetMint: mint, targetEscrow,
    burnMode: 0, epochSlots: 100n, minBatchQuote: 1n * POS_SCALE, reserveRateE6: 1n * POS_SCALE,
  })]);
  console.log("  rewardInit OK");

  // 5. Parse reward cfg
  const { parseRewardCfg } = await import("../src/lean/parsers.js");
  const rcfg = parseRewardCfg(Buffer.from((await conn.getAccountInfo(cfg))!.data));
  console.log(`  Reward cfg: activeEpochId=${rcfg.activeEpochId}, activeQuote=${rcfg.activeQuote}, rollover=${rcfg.rolloverQuote}`);

  // 6. Trade to generate fees (multiple trades to exceed minBatchQuote=$1.00)
  const oL = Keypair.generate(), oS = Keypair.generate();
  const pL = (await newAcc(P, PORTFOLIO_SIZE)).publicKey, pS = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  await send("initPortfolio(L)", [initPortfolio(P, { dex, portfolio: pL, owner: oL.publicKey })], [oL]);
  await send("initPortfolio(S)", [initPortfolio(P, { dex, portfolio: pS, owner: oS.publicKey })], [oS]);
  await send("deposit(L)", [depositCollateral(P, V, { portfolio: pL, depositor: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  await send("deposit(S)", [depositCollateral(P, V, { portfolio: pS, depositor: funder.publicKey, sourceToken: fTok, amount: 500n * POS_SCALE })]);
  // Each trade: 5 base * $100 * 2bps/side = $0.20. Need 6 trades to exceed $1.00 minBatch.
  for (let i = 0; i < 6; i++) {
    await send(`trade(${i})`, [trade(P, { dex, market: mkt, longPortfolio: pL, longOwner: oL.publicKey, shortPortfolio: pS, shortOwner: oS.publicKey, mode: TRADE_MODE.OPEN, qty: 5n * POS_SCALE })], [oL, oS]);
  }
  await sleep(1500);
  const mk2 = await parseMarket(Buffer.from((await conn.getAccountInfo(mkt))!.data));
  console.log(`  After 6 trades: rewardAccrued=${mk2.rewardAccrued} ($${U(mk2.rewardAccrued)})`);

  // 7. Try StartEpoch
  const epochKp = await newAcc(RM, 104);
  const r = await (await import("../src/lean/index.js")).rewardStartEpoch(RM, {
    cfg, epochAcc: epochKp.publicKey, dex, market: mkt, quoteMint: mint, dexVault: V.vault, quoteVault, percolator: P,
  });
  try {
    await send("StartEpoch", [r], []);
    console.log("  StartEpoch OK");
  } catch (e) {
    console.log(`  StartEpoch FAILED: ${String(e).slice(0, 200)}`);
  }

  console.log("\nDone.");
  process.exit(0);
}
main().catch(e => { console.error(String(e).slice(0, 400)); process.exit(1); });
