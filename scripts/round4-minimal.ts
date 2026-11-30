/**
 * Minimal test: initPortfolio with funder as owner (matching devnet-smoke pattern exactly)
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

async function main() {
  await assertDevnet(conn);
  console.log("=== MINIMAL INITPORTFOLIO TEST ===\n");

  const mint = await createMint(conn, funder, funder.publicKey, null, 6);
  const feeVault = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  const fTok = await createAccount(conn, funder, mint, funder.publicKey, Keypair.generate());
  await mintTo(conn, funder, mint, fTok, funder, 10_000n * POS_SCALE);

  const dex = (await newAcc(P, DEX_SIZE)).publicKey;
  await send("initDex", [initDex(P, { dex, admin: funder.publicKey, mint, feeVault, decimals: 6, createFee: 0n })]);
  console.log("  initDex OK");

  const oracle = Keypair.generate();
  const params: MarketParams = {
    initPrice: 100n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
    maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n,
  };
  const mkt = (await newAcc(P, MARKET_SIZE)).publicKey;
  await send("createMarket", [createMarket(P, { dex, market: mkt, mint, oracleAuth: oracle.publicKey, creator: funder.publicKey, creatorToken: fTok, feeVault, params })]);
  console.log("  createMarket OK");

  // Test 1: initPortfolio with funder as owner (like devnet-smoke)
  const pfl1 = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  try {
    await send("initPortfolio(funder owner)", [initPortfolio(P, { dex, portfolio: pfl1, owner: funder.publicKey })]);
    console.log("  initPortfolio(funder) OK");
  } catch (e) {
    console.log(`  initPortfolio(funder) FAILED: ${String(e).slice(0, 200)}`);
  }

  // Test 2: initPortfolio with separate owner keypair
  const pfl2 = (await newAcc(P, PORTFOLIO_SIZE)).publicKey;
  const o2 = Keypair.generate();
  try {
    await send("initPortfolio(separate owner)", [initPortfolio(P, { dex, portfolio: pfl2, owner: o2.publicKey })], [o2]);
    console.log("  initPortfolio(separate) OK");
  } catch (e) {
    console.log(`  initPortfolio(separate) FAILED: ${String(e).slice(0, 200)}`);
  }

  console.log("\nDone.");
  process.exit(0);
}
main().catch(e => { console.error(String(e).slice(0, 400)); process.exit(1); });
