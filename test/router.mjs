import fs from "node:fs";
import { encodeFunctionData, decodeFunctionResult, keccak256, encodeAbiParameters, concat, getCreate2Address } from "viem";
import { RPC, STOCKS } from "../worker/src/markets.js";

const stdOut = JSON.parse(fs.readFileSync("./contracts/build/ZoxtiRouter.standard-input.json", "utf8"));
const art = JSON.parse(fs.readFileSync("./contracts/build/ZoxtiRouter.json", "utf8"));

// Compile runtime bytecode to use in stateOverride
import { createRequire } from "node:module";
const solc = createRequire(import.meta.url)("solc");
const compiled = JSON.parse(solc.compile(JSON.stringify(stdOut)));
const runtimeHex = "0x" + compiled.contracts["ZoxtiRouter.sol"].ZoxtiRouter.evm.deployedBytecode.object;

const ROUTER_ADDR = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const BUYER = "0x1111111111111111111111111111111111111111";
const PARTNER = "0x2222222222222222222222222222222222222222";
const COLLECTOR = "0x3333333333333333333333333333333333333333";

// Storage layout of ZoxtiRouter:
// slot 0: owner (20)
// slot 1: feeCollector (20)
// slot 2: projectToken (20)
// slot 3: discountMinBalance
// slot 4: partnerBoostMinBalance
// slot 5: feeBps (uint16) | partnerShareBps (uint16) | boostedShareBps (uint16)
// slot 6: gasStipendWei
const slot0 = "0x" + BUYER.slice(2).padStart(64, "0");
const slot1 = "0x" + COLLECTOR.slice(2).padStart(64, "0");
// packed slot 5: boostedShareBps (7000=0x1b58) << 32 | partnerShareBps (5000=0x1388) << 16 | feeBps (50=0x0032)
const slot5 = "0x" + ((7000n << 32n) | (5000n << 16n) | 50n).toString(16).padStart(64, "0");
const slot6 = "0x" + (400000000000000n).toString(16).padStart(64, "0");

const baseState = {
  [ROUTER_ADDR]: {
    code: runtimeHex,
    balance: "0x0",
    stateDiff: {
      ["0x" + (0n).toString(16).padStart(64, "0")]: slot0,
      ["0x" + (1n).toString(16).padStart(64, "0")]: slot1,
      ["0x" + (5n).toString(16).padStart(64, "0")]: slot5,
      ["0x" + (6n).toString(16).padStart(64, "0")]: slot6,
    },
  },
  [BUYER]: { balance: "0x" + (2n * 10n ** 18n).toString(16) },
};

async function rpcCall(to, data, value = 0n, extraOverride = {}) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [
        { from: BUYER, to, data, value: "0x" + value.toString(16) },
        "latest",
        { ...baseState, ...extraOverride },
      ],
    }),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message + " " + (j.error.data || ""));
  return j.result;
}

// 1. Test buyStock (1-hop NVDA)
const buyNvdaData = encodeFunctionData({
  abi: art.abi,
  functionName: "buyStock",
  args: [
    STOCKS.NVDA.address,
    STOCKS.NVDA.routes[0][0].pool,
    "0x0000000000000000000000000000000000000000",
    100000000000000000n, // min 0.1 NVDA
    PARTNER,
    BUYER,
  ],
});
const nvdaRaw = await rpcCall(ROUTER_ADDR, buyNvdaData, 50000000000000000n);
const nvdaOut = decodeFunctionResult({ abi: art.abi, functionName: "buyStock", data: nvdaRaw });
console.log("[OK] ZoxtiRouter.buyStock(NVDA, 0.05 ETH) ->", (Number(nvdaOut) / 1e18).toFixed(4), "NVDA");

// 2. Test buyStock (2-hop TSLA via USDG)
const buyTslaData = encodeFunctionData({
  abi: art.abi,
  functionName: "buyStock",
  args: [
    STOCKS.TSLA.address,
    STOCKS.TSLA.routes.at(-1)[0].pool,
    STOCKS.TSLA.routes.at(-1)[1].pool,
    100000000000000000n,
    PARTNER,
    BUYER,
  ],
});
const tslaRaw = await rpcCall(ROUTER_ADDR, buyTslaData, 100000000000000000n);
const tslaOut = decodeFunctionResult({ abi: art.abi, functionName: "buyStock", data: tslaRaw });
console.log("[OK] ZoxtiRouter.buyStock(TSLA, 0.10 ETH, 2-hop) ->", (Number(tslaOut) / 1e18).toFixed(4), "TSLA");

// 3. Test predictOrderAddress + settleOrder (CREATE2 auto-settlement with 0-ETH buyer receiving gas stipend + NVDA)
const userSalt = keccak256("0x123456");
const predData = encodeFunctionData({
  abi: art.abi,
  functionName: "predictOrderAddress",
  args: [BUYER, STOCKS.NVDA.address, 100000000000000000n, PARTNER, userSalt],
});
const predRaw = await rpcCall(ROUTER_ADDR, predData);
const [orderAddr, fullSalt] = decodeFunctionResult({ abi: art.abi, functionName: "predictOrderAddress", data: predRaw });
console.log("[OK] Predicted CREATE2 Order Vault:", orderAddr, "salt:", fullSalt.slice(0, 14) + "...");

const settleData = encodeFunctionData({
  abi: art.abi,
  functionName: "settleOrder",
  args: [
    BUYER,
    STOCKS.NVDA.address,
    100000000000000000n,
    PARTNER,
    userSalt,
    STOCKS.NVDA.routes[0][0].pool,
    "0x0000000000000000000000000000000000000000",
  ],
});
const settleRaw = await rpcCall(ROUTER_ADDR, settleData, 0n, {
  [orderAddr]: { balance: "0x" + (50000000000000000n).toString(16) },
});
const settledOut = decodeFunctionResult({ abi: art.abi, functionName: "settleOrder", data: settleRaw });
console.log("[OK] ZoxtiRouter.settleOrder(0.05 ETH in CREATE2 vault) ->", (Number(settledOut) / 1e18).toFixed(4), "NVDA delivered to buyer");

// 4. Test refundOrder
const refundData = encodeFunctionData({
  abi: art.abi,
  functionName: "refundOrder",
  args: [BUYER, STOCKS.NVDA.address, 100000000000000000n, PARTNER, userSalt],
});
const refundRaw = await rpcCall(ROUTER_ADDR, refundData, 0n, {
  [orderAddr]: { balance: "0x" + (50000000000000000n).toString(16) },
});
const refundedWei = decodeFunctionResult({ abi: art.abi, functionName: "refundOrder", data: refundRaw });
console.log("[OK] ZoxtiRouter.refundOrder ->", Number(refundedWei) / 1e18, "ETH refunded to buyer");

void encodeAbiParameters;
void concat;
void getCreate2Address;
