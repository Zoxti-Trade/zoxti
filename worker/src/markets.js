import { encodeFunctionData, keccak256, encodeAbiParameters, concat, getCreate2Address, parseAbi } from "viem";

export const CHAIN_ID = 4663;
export const RPC = "https://rpc.mainnet.chain.robinhood.com";
// The official RPC answers 429 to Cloudflare Worker IPs, so no-key public providers go first.
const PUBLIC_RPCS = ["https://robinhood.drpc.org", "https://robinhood-rpc.publicnode.com", "https://robinhood.rpc.blxrbdn.com", RPC];
let rpcOverride = "";

export function setRpcUrl(url) {
  rpcOverride = url || "";
}

const LIMIT_ERR = /limit|rate|batch|too many|capacity|exceed|range|unauthori|forbidden/i;

function rowsOk(body, data) {
  const rows = Array.isArray(data) ? data : [data];
  if (Array.isArray(body) && (!Array.isArray(data) || data.length !== body.length)) return false;
  return rows.every((r) => r && ("result" in r || (r.error && !LIMIT_ERR.test(r.error.message || ""))));
}

export async function rpcPost(body) {
  const urls = rpcOverride ? [rpcOverride, ...PUBLIC_RPCS] : PUBLIC_RPCS;
  let last = "";
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) { last = `${res.status}`; continue; }
      const data = await res.json();
      if (rowsOk(body, data)) return data;
      last = JSON.stringify(Array.isArray(data) ? data.find((r) => r.error)?.error : data.error).slice(0, 120);
    } catch (err) {
      last = err.message;
    }
  }
  throw new Error(`Robinhood Chain RPC failed (${last})`);
}
export const FALLBACK_ROUTER = "0xe492912f37c2a4eca45d42dc67548f4c6cd7ce2b";
export const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
export const ZERO_ADDR = "0x0000000000000000000000000000000000000000";
const SLIPPAGE_BPS = 100n;
const Q96 = 2n ** 96n;

const slot0Abi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)",
]);

export const ZOXTI_ROUTER_ABI = parseAbi([
  "function buyStock(address stock, address pool1, address pool2, uint256 minOut, address referrer, address recipient) payable returns (uint256 stockOut)",
  "function settleOrder(address buyer, address stock, uint256 minOut, address referrer, bytes32 userSalt, address pool1, address pool2) returns (uint256 stockOut)",
  "function refundOrder(address buyer, address stock, uint256 minOut, address referrer, bytes32 userSalt) returns (uint256 refundedWei)",
  "function sellStockForEth(address stock, uint256 stockIn, address pool1, address pool2, uint256 minEthOut, address referrer, address recipient) returns (uint256 ethOut)",
  "function sellStockForUsdg(address stock, uint256 stockIn, address pool1, address pool2, uint256 minUsdgOut, address recipient) returns (uint256 usdgOut)",
  "function predictOrderAddress(address buyer, address stock, uint256 minOut, address referrer, bytes32 userSalt) view returns (address predicted, bytes32 fullSalt)",
  "function totalOrdersSettled() view returns (uint256)",
  "function totalEthRouted() view returns (uint256)",
  "function totalPartnerEthPaid() view returns (uint256)",
  "function partnerEarnedWei(address partner) view returns (uint256)",
  "function partnerVolumeWei(address partner) view returns (uint256)",
  "function projectToken() view returns (address)",
  "function discountMinBalance() view returns (uint256)",
  "function partnerBoostMinBalance() view returns (uint256)",
  "function feeBps() view returns (uint16)",
  "function partnerShareBps() view returns (uint16)",
  "function boostedShareBps() view returns (uint16)",
  "function hasFeeDiscount(address user) view returns (bool)",
]);

const P = {
  wethUsdg100: "0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca",
  nvdaWeth500: "0x62AB521f71431f78ac374CdbadC6cda3c8916b6C",
  nvdaWeth3000: "0xC0Be1cb0f674D9737C72B2A63fC542361185b807",
  tslaWeth3000: "0xA953CA88ff430e9487c60cA34d757414f4efdA07",
  tslaUsdg3000: "0xf4ACdAEEB7022862A763C9B1B885e11191c889E3",
  spyWeth500: "0xDDCBBa3666f578E3F09516f21Ff85BFee859AB5e",
  spyUsdg500: "0xa7Bb1AC63BBaB0C44316E6c8C455213441689167",
  aaplWeth500: "0x8bb3514e2204E1cDF3Ac149EFEe7Ff04D91B719f",
  aaplUsdg500: "0xAae0d815EE56e4092a5E5C2911E676Fea50B2d6D",
  qqqWeth3000: "0xA40D00a55d43bA2d188039DCF88bD68f4F133E78",
  qqqUsdg500: "0xD60A5d14dB690B7Afad71F76B108071D7175597d",
  msftUsdg3000: "0xeb60bCD1D920ad6E102690CCFC6fB488899E1510",
  amznUsdg3000: "0x8AC92DA74AB5F3b1d024Dc1943Ad7e15Dc4179Ef",
  metaWeth3000: "0xa4BdB396a69617eb7F70E2cc1EF526f7340b1B0d",
  metaUsdg500: "0xBFEB2e8aDC8AD18878cB4c625e24030B9671E44D",
  googlUsdg500: "0x34D0dC122CF9A8Eb296fC5e0D3A233625D7d19b7",
  coinWeth3000: "0x6707aeAc7D0e519B083219d27BB427364363183A",
  coinUsdg500: "0x3a6eC0aa6C702323414d449B5F60f4B742A82dED",
};

const TOKEN0 = {
  [P.wethUsdg100.toLowerCase()]: WETH,
  [P.nvdaWeth500.toLowerCase()]: WETH,
  [P.nvdaWeth3000.toLowerCase()]: WETH,
  [P.tslaWeth3000.toLowerCase()]: WETH,
  [P.tslaUsdg3000.toLowerCase()]: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d",
  [P.spyWeth500.toLowerCase()]: WETH,
  [P.spyUsdg500.toLowerCase()]: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0c",
  [P.aaplWeth500.toLowerCase()]: WETH,
  [P.aaplUsdg500.toLowerCase()]: USDG,
  [P.qqqWeth3000.toLowerCase()]: WETH,
  [P.qqqUsdg500.toLowerCase()]: USDG,
  [P.msftUsdg3000.toLowerCase()]: USDG,
  [P.amznUsdg3000.toLowerCase()]: "0x12f190a9F9d7D37a250758b26824B97CE941bF54",
  [P.metaWeth3000.toLowerCase()]: WETH,
  [P.metaUsdg500.toLowerCase()]: USDG,
  [P.googlUsdg500.toLowerCase()]: "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3",
  [P.coinWeth3000.toLowerCase()]: WETH,
  [P.coinUsdg500.toLowerCase()]: USDG,
};

function hop(pool, tokenIn, tokenOut, fee) {
  const t0 = TOKEN0[pool.toLowerCase()];
  if (!t0) throw new Error("unknown pool " + pool);
  return { pool, token0: t0, fee, tokenIn, tokenOut };
}

function stockDef(name, address, directPool, directFee, usdgPool, usdgFee) {
  const routes = [];
  if (directPool) routes.push([hop(directPool, WETH, address, directFee)]);
  if (usdgPool) {
    routes.push([
      hop(P.wethUsdg100, WETH, USDG, 100),
      hop(usdgPool, USDG, address, usdgFee),
    ]);
  }
  return { name, address, decimals: 18, routes };
}

export const STOCKS = {
  NVDA: {
    name: "NVIDIA",
    address: "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec",
    decimals: 18,
    routes: [
      [hop(P.nvdaWeth500, WETH, "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec", 500)],
      [hop(P.nvdaWeth3000, WETH, "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec", 3000)],
    ],
  },
  TSLA: stockDef("Tesla", "0x322f0929c4625ed5bad873c95208d54e1c003b2d", P.tslaWeth3000, 3000, P.tslaUsdg3000, 3000),
  SPY: stockDef("S&P 500 ETF", "0x117cc2133c37b721f49de2a7a74833232b3b4c0c", P.spyWeth500, 500, P.spyUsdg500, 500),
  AAPL: stockDef("Apple", "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9", P.aaplWeth500, 500, P.aaplUsdg500, 500),
  QQQ: stockDef("Invesco QQQ", "0xd5f3879160bc7c32ebb4dc785f8a4f505888de68", P.qqqWeth3000, 3000, P.qqqUsdg500, 500),
  MSFT: stockDef("Microsoft", "0xe93237c50d904957cf27e7b1133b510c669c2e74", null, 0, P.msftUsdg3000, 3000),
  AMZN: stockDef("Amazon", "0x12f190a9f9d7d37a250758b26824b97ce941bf54", null, 0, P.amznUsdg3000, 3000),
  META: stockDef("Meta Platforms", "0xc0d6457c16cc70d6790dd43521c899c87ce02f35", P.metaWeth3000, 3000, P.metaUsdg500, 500),
  GOOGL: stockDef("Alphabet", "0x2e0847e8910a9732eb3fb1bb4b70a580adad4fe3", null, 0, P.googlUsdg500, 500),
  COIN: stockDef("Coinbase", "0x6330d8c3178a418788df01a47479c0ce7ccf450b", P.coinWeth3000, 3000, P.coinUsdg500, 500),
};

export const PAY_SOURCES = {
  BTC: {
    id: "BTC",
    label: "Bitcoin (BTC)",
    unit: "sats",
    originChainId: 8253038,
    originCurrency: "bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8",
    decimals: 8,
    kind: "btc",
    presets: [
      { label: "0.005 BTC", amount: "500000" },
      { label: "0.01 BTC", amount: "1000000" },
      { label: "0.05 BTC", amount: "5000000" },
    ],
  },
  BASE_USDC: {
    id: "BASE_USDC",
    label: "USDC (Base)",
    unit: "USDC",
    originChainId: 8453,
    originCurrency: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    decimals: 6,
    kind: "evm",
    presets: [
      { label: "$50", amount: "50000000" },
      { label: "$250", amount: "250000000" },
      { label: "$1,000", amount: "1000000000" },
    ],
  },
  ARB_USDT: {
    id: "ARB_USDT",
    label: "USDT (Arbitrum)",
    unit: "USDT",
    originChainId: 42161,
    originCurrency: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
    decimals: 6,
    kind: "evm",
    presets: [
      { label: "$50", amount: "50000000" },
      { label: "$250", amount: "250000000" },
      { label: "$1,000", amount: "1000000000" },
    ],
  },
  RH_ETH: {
    id: "RH_ETH",
    label: "ETH (Robinhood Chain)",
    unit: "ETH",
    originChainId: 4663,
    originCurrency: ZERO_ADDR,
    decimals: 18,
    kind: "rh",
    presets: [
      { label: "0.05 ETH", amount: "50000000000000000" },
      { label: "0.25 ETH", amount: "250000000000000000" },
      { label: "1 ETH", amount: "1000000000000000000" },
    ],
  },
};

export function quoteHop(sqrtP, liquidity, amountIn, fee, zeroForOne) {
  const amount = (amountIn * (1_000_000n - BigInt(fee))) / 1_000_000n;
  if (liquidity === 0n || amount === 0n) return 0n;
  if (zeroForOne) {
    const num = liquidity << 96n;
    const den = num / sqrtP + amount;
    const next = (num + den - 1n) / den;
    if (next >= sqrtP) return 0n;
    return (liquidity * (sqrtP - next)) / Q96;
  }
  const next = sqrtP + (amount << 96n) / liquidity;
  if (next <= sqrtP) return 0n;
  return (liquidity * Q96 * (next - sqrtP)) / (next * sqrtP);
}

async function readPools(hops) {
  const body = [];
  for (const h of hops) {
    for (const fn of ["slot0", "liquidity"]) {
      body.push({
        jsonrpc: "2.0",
        id: body.length,
        method: "eth_call",
        params: [{
          to: h.pool,
          data: encodeFunctionData({ abi: slot0Abi, functionName: fn }),
        }, "latest"],
      });
    }
  }
  const rows = await rpcPost(body);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return hops.map((h, i) => {
    const a = byId.get(i * 2);
    const b = byId.get(i * 2 + 1);
    if (!a?.result || a.result === "0x" || !b?.result) throw new Error("pool " + h.pool + " did not answer");
    return {
      ...h,
      sqrtP: BigInt(a.result.slice(0, 66)),
      liquidity: BigInt(b.result),
    };
  });
}

export async function bestRoute(symbol, ethIn) {
  const market = STOCKS[symbol];
  if (!market) throw new Error("unknown stock");
  if (ethIn <= 0n) throw new Error("no ETH to swap");
  const netEth = (ethIn * 9950n) / 10_000n; // after 0.50% router fee
  let best = null;
  for (const route of market.routes) {
    const hops = await readPools(route);
    let amount = netEth;
    let dead = false;
    for (const h of hops) {
      const zeroForOne = h.token0.toLowerCase() === h.tokenIn.toLowerCase();
      amount = quoteHop(h.sqrtP, h.liquidity, amount, h.fee, zeroForOne);
      if (amount === 0n) dead = true;
    }
    if (!dead && (!best || amount > best.amountOut)) best = { amountOut: amount, hops };
  }
  if (!best) throw new Error("no pool can fill this size");
  const minOut = (best.amountOut * (10_000n - SLIPPAGE_BPS)) / 10_000n;
  return { ...best, minOut, market };
}

export async function routeLadder(symbol, ethAmounts) {
  const market = STOCKS[symbol];
  if (!market) throw new Error("unknown stock");
  const read = await Promise.all(market.routes.map((r) => readPools(r).catch(() => null)));
  return ethAmounts.map((ethIn) => {
    const netEth = (ethIn * 9950n) / 10_000n;
    let best = null;
    for (const hops of read) {
      if (!hops) continue;
      let amount = netEth;
      for (const h of hops) {
        const zeroForOne = h.token0.toLowerCase() === h.tokenIn.toLowerCase();
        amount = quoteHop(h.sqrtP, h.liquidity, amount, h.fee, zeroForOne);
        if (amount === 0n) break;
      }
      if (amount > 0n && (!best || amount > best.amountOut)) best = { amountOut: amount, hops };
    }
    return { ethIn, ...(best || { amountOut: 0n, hops: [] }) };
  });
}

export async function bestSellRoute(symbol, stockIn) {
  const market = STOCKS[symbol];
  if (!market) throw new Error("unknown stock");
  if (stockIn <= 0n) throw new Error("no stock to sell");
  let best = null;
  for (const buyRoute of market.routes) {
    const sellRoute = [...buyRoute].reverse().map((h) => ({
      pool: h.pool,
      token0: h.token0,
      fee: h.fee,
      tokenIn: h.tokenOut,
      tokenOut: h.tokenIn,
    }));
    const hops = await readPools(sellRoute);
    let amount = stockIn;
    let dead = false;
    for (const h of hops) {
      const zeroForOne = h.token0.toLowerCase() === h.tokenIn.toLowerCase();
      amount = quoteHop(h.sqrtP, h.liquidity, amount, h.fee, zeroForOne);
      if (amount === 0n) dead = true;
    }
    const netOut = (amount * 9950n) / 10_000n;
    if (!dead && (!best || netOut > best.amountOut)) best = { amountOut: netOut, hops };
  }
  if (!best) throw new Error("no pool can fill this sell");
  const minOut = (best.amountOut * (10_000n - SLIPPAGE_BPS)) / 10_000n;
  return { ...best, minOut, market };
}

const fallbackSwapAbi = parseAbi([
  "function swap((uint8,address,address,address,uint24,int24,address,bytes,address,bytes32)[] hops, address tokenOut, uint256 amountIn, uint256 minOut, uint256 deadline) payable",
]);

export function buildSwap({ hops, minOut, value, stock, referrer, recipient, routerAddress }) {
  if (routerAddress && routerAddress !== ZERO_ADDR) {
    const pool1 = hops[0].pool;
    const pool2 = hops[1]?.pool || ZERO_ADDR;
    const data = encodeFunctionData({
      abi: ZOXTI_ROUTER_ABI,
      functionName: "buyStock",
      args: [
        stock || hops[hops.length - 1].tokenOut,
        pool1,
        pool2,
        minOut,
        referrer || ZERO_ADDR,
        recipient || ZERO_ADDR,
      ],
    });
    return { to: routerAddress, data, value: value.toString(), mode: "zoxti-router" };
  }
  const zeroWord = "0x0000000000000000000000000000000000000000000000000000000000000000";
  const steps = hops.map((h) => [1, h.tokenIn, h.tokenOut, h.pool, h.fee, 0, ZERO_ADDR, "0x", ZERO_ADDR, zeroWord]);
  const data = encodeFunctionData({
    abi: fallbackSwapAbi,
    functionName: "swap",
    args: [steps, ZERO_ADDR, value, minOut, BigInt(Math.floor(Date.now() / 1000) + 1200)],
  });
  return { to: FALLBACK_ROUTER, data, value: value.toString(), mode: "fallback-router" };
}

export function buildSellSwap({ hops, minOut, stockIn, stock, referrer, recipient, routerAddress }) {
  const target = routerAddress && routerAddress !== ZERO_ADDR ? routerAddress : FALLBACK_ROUTER;
  if (target !== FALLBACK_ROUTER) {
    const pool1 = hops[0].pool;
    const pool2 = hops[1]?.pool || ZERO_ADDR;
    const data = encodeFunctionData({
      abi: ZOXTI_ROUTER_ABI,
      functionName: "sellStockForEth",
      args: [
        stock,
        stockIn,
        pool1,
        pool2,
        minOut,
        referrer || ZERO_ADDR,
        recipient || ZERO_ADDR,
      ],
    });
    return { to: target, data, value: "0", spender: target };
  }
  const zeroWord = "0x0000000000000000000000000000000000000000000000000000000000000000";
  const steps = hops.map((h) => [1, h.tokenIn, h.tokenOut, h.pool, h.fee, 0, ZERO_ADDR, "0x", ZERO_ADDR, zeroWord]);
  const data = encodeFunctionData({
    abi: fallbackSwapAbi,
    functionName: "swap",
    args: [steps, ZERO_ADDR, stockIn, minOut, BigInt(Math.floor(Date.now() / 1000) + 1200)],
  });
  return { to: FALLBACK_ROUTER, data, value: "0", spender: FALLBACK_ROUTER };
}

void keccak256;
void encodeAbiParameters;
void concat;
void getCreate2Address;
