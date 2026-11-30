/**
 * PERCOLATOR ROUND 4 — MAINNET READ-ONLY RECON
 *
 * Fetches and parses all five bounty targets + DEX state from mainnet.
 * Zero transactions sent — read-only RPC calls only.
 *
 *   SOLANA_RPC_URL=<mainnet-beta rpc> npx tsx scripts/mainnet-recon.ts
 */
import {
  Connection, PublicKey,
} from "@solana/web3.js";
import * as fs from "fs";
import {
  LEAN_MAINNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE,
  ORACLE_AMM_CTX_SIZE, POS_SCALE, parseDex, parseMarket, parsePortfolio,
  parseInsReceipt, parseOracleAmmCtx, parseRewardCfg, deriveDexVault,
  checkDexInvariants, type Market, type Portfolio,
} from "../src/lean/index.js";

const RPC = process.env.SOLANA_RPC_URL!;
if (!RPC) throw new Error("set SOLANA_RPC_URL");
const conn = new Connection(RPC, "confirmed");

const P = LEAN_MAINNET.percolator;
const RM = LEAN_MAINNET.rewardModule;
const ORACLE_AMM = new PublicKey("D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7");
const DEX = new PublicKey("6ogqEo6qbCY5dmjkBQNXntoESE4HDHwKQGnushbPysFn");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

const BTC_MKT = new PublicKey("4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp");
const ETH_MKT = new PublicKey("74R9JRiAPgt1J7Aq9UVS2uhzY8hNds6J5tEjGwqAbB16");
const BTC_INS = new PublicKey("9LzCRhTBJX4dWydKXE9qiXPzn6W6Hu81X1nckj2nvmeJ");
const ETH_INS = new PublicKey("H5pNGMeRz4w6C2xPRUtbyqM7VYfvsakB65H6NQjUZCxF");
const VAULT_PFL = new PublicKey("4oqFBi5VnGrUiwPEC8SZ9kJXHQi2QSucCBQE3TtGMMj7");
const USER_CROSS = new PublicKey("9vtoSvrhv5vw7qt6oUdBw835B4pejrmbjWmie3uz2RMh");
const AMM_LP = new PublicKey("FZ2C2kHZAumbmW4fSTgPbFbYYsHEwGEoBNDzVSW5UUCQ");
const AMM_CTX = new PublicKey("9Uma1UzFPj3oV1snyR9XqGWs4pCSa36aquQBpwJbDYtJ");

const U = (n: bigint) => (Number(n) / 1e6).toFixed(4);

async function getData(k: PublicKey): Promise<Buffer | null> {
  const a = await conn.getAccountInfo(k, "confirmed");
  return a ? Buffer.from(a.data) : null;
}

async function main() {
  console.log("=== PERCOLATOR ROUND 4 — MAINNET RECON ===\n");
  console.log(`RPC: ${RPC}\n`);

  // ---- DEX
  const dexBuf = await getData(DEX);
  if (!dexBuf) { console.log("DEX account not found"); process.exit(1); }
  const dex = parseDex(dexBuf);
  const vaultBuf = await getData(dex.vault);
  const spl = vaultBuf ? vaultBuf.readBigUInt64LE(64) : 0n;
  const sum = dex.totalCapital + dex.totalInsurance + dex.totalResidual + dex.totalSurplus + dex.totalRewards;
  console.log("DEX");
  console.log(`  vaultBalance=$${U(dex.vaultBalance)}  SPL=$${U(spl)}  C+I+R+S+Rew=$${U(sum)}`);
  console.log(`  conservation: ${dex.vaultBalance === spl && spl === sum ? "HOLDS" : "BROKEN"}`);
  console.log(`  createFee=$${U(dex.createFee)}  nextMarketId=${dex.nextMarketId}`);

  // ---- Markets
  for (const [name, mkt] of [["BTC/USD", BTC_MKT], ["ETH/USD", ETH_MKT]]) {
    const mb = await getData(mkt);
    if (!mb) { console.log(`${name} market not found`); continue; }
    const m = parseMarket(mb);
    console.log(`\n${name} market ${mkt.toBase58().slice(0,8)}…`);
    console.log(`  status=${m.statusName}  mark=$${U(m.markPrice)}  oiLong=$${U(m.oiLong)}  oiShort=$${U(m.oiShort)}`);
    console.log(`  insurance=$${U(m.insurance)}  insFronted=$${U(m.insFronted)}  totalInsShares=${m.totalInsShares}`);
    console.log(`  rewardBps=${m.rewardBps}  rewardAccrued=$${U(m.rewardAccrued)}`);
    console.log(`  fundingCfg=${JSON.stringify(m.funding)}  premiumE6=${m.premiumE6}`);
    console.log(`  maxMoveBps=${m.maxMoveBps}  maxStaleness=${m.maxStaleness}  lastOracleSlot=${m.lastOracleSlot}`);
    console.log(`  oracleAuth=${m.oracleAuth.toBase58().slice(0,8)}…  marketAdmin=${m.marketAdmin?.toBase58().slice(0,8) ?? "burned"}…`);
  }

  // ---- Insurance receipts
  for (const [name, ins] of [["BTC insurance", BTC_INS], ["ETH insurance", ETH_INS]]) {
    const ib = await getData(ins);
    if (!ib) { console.log(`${name} receipt not found`); continue; }
    const r = parseInsReceipt(ib);
    console.log(`\n${name} receipt ${ins.toBase58().slice(0,8)}…`);
    console.log(`  owner=${r.owner.toBase58().slice(0,8)}…  shares=${r.shares}  marketId=${r.marketId}`);
  }

  // ---- Portfolios
  for (const [name, pfl] of [["Vault portfolio", VAULT_PFL], ["User cross", USER_CROSS], ["AMM LP", AMM_LP]]) {
    const pb = await getData(pfl);
    if (!pb) { console.log(`${name} portfolio not found`); continue; }
    const p = parsePortfolio(pb);
    const openLegs = p.legs.filter((l) => l.side !== 0);
    console.log(`\n${name} portfolio ${pfl.toBase58().slice(0,8)}…`);
    console.log(`  capital=$${U(p.capital)}  totalLockedMm=$${U(p.totalLockedMm)}  totalIm=$${U(p.totalIm)}`);
    console.log(`  legs=${openLegs.length}/${p.legCount}  matcherCtx=${p.matcherCtx.toBase58().slice(0,8)}…`);
    for (const l of openLegs) {
      console.log(`    leg ${l.index}: ${l.sideName} rawBasis=$${U(l.rawBasis)} entryK=$${U(l.entryK)} posPnl=$${U(l.posPnl)} lockedMm=$${U(l.lockedMm)} marketId=${l.marketId}`);
    }
  }

  // ---- AMM ctx
  const acb = await getData(AMM_CTX);
  if (acb) {
    const a = parseOracleAmmCtx(acb);
    console.log(`\nAMM ctx ${AMM_CTX.toBase58().slice(0,8)}…`);
    console.log(`  layout=${a.layout}  status=${a.status}  paused=${a.paused}  owner=${a.owner?.toBase58().slice(0,8) ?? "burned"}…`);
    console.log(`  baseSpread=${a.baseSpreadBps}  reduceSpread=${a.reduceSpreadBps}  maxSkew=${a.maxSkewBps}`);
    console.log(`  impact=${a.impactBps}  maxUtil=${a.maxUtilBps}  crossBeta=${a.crossBetaBps}`);
    console.log(`  toxicFlowMax=${a.toxicFlowMaxBps}  volMult=${a.volMultBps}  ewmaDecaySlots=${a.ewmaDecaySlots}`);
    for (const s of a.slots) {
      console.log(`    slot marketId=${s.marketId} maxInvQty=$${U(s.maxInvQty)} maxFillQty=$${U(s.maxFillQty)} tradeFeeBps=${s.tradeFeeBps}`);
    }
  } else {
    console.log("\nAMM ctx not found");
  }

  console.log("\n=== RECON COMPLETE ===");
  console.log("All data is read-only. No transactions were sent.");
}
main().catch(e => { console.error(String(e).slice(0, 500)); process.exit(1); });
