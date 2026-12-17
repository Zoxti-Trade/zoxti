import { encodeFunctionData, parseAbi, keccak256, toHex } from "viem";
import {
  bestRoute,
  bestSellRoute,
  routeLadder,
  buildSwap,
  buildSellSwap,
  STOCKS,
  PAY_SOURCES,
  rpcPost,
  setRpcUrl,
  WETH,
  USDG,
  ZERO_ADDR,
  ZOXTI_ROUTER_ABI,
  FALLBACK_ROUTER,
} from "./markets.js";
import { renderPage, renderNotFound } from "./pages.js";

const RELAY = "https://api.relay.link/quote";
const RELAY_V3 = "https://api.relay.link/quote/v3";
const BTC = "bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8";
const RATE_USERS = [
  "1PuJjnF476W3zXfVYmJfGnouzFDAXakkL4",
  "34xp4vRoCGJym3xR7yCVPFHoCNxv4Twseo",
];
const RATE_EVM_USER = "0x1111111111111111111111111111111111111111";
const RATE_RECIPIENT = "0x1111111111111111111111111111111111111111";
const BLOCKED = new Set(["US", "CA", "GB", "CH", "RU", "BY", "UA"]);

const erc20Abi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
]);

const rateCache = new Map();
const boardCache = { at: 0, data: null };
const feedCache = { at: 0, items: [] };
const orderStore = new Map();

function countryOf(request) {
  return (request.cf && request.cf.country) || request.headers.get("cf-ipcountry") || "";
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    },
  });
}

function isEvm(a) {
  return /^0x[0-9a-fA-F]{40}$/.test(a || "");
}

function isBtc(a) {
  return /^(bc1[qp][a-z0-9]{10,}|[13][a-km-zA-HJ-NP-Z1-9]{24,})$/.test(a || "");
}

async function rpcBatch(calls) {
  const rows = await rpcPost(calls);
  return new Map(rows.map((r) => [r.id, r]));
}

let relayKey = "";
const spotCache = { at: 0, data: null };

async function spotPrices() {
  if (spotCache.data && Date.now() - spotCache.at < 30_000) return spotCache.data;
  let data = null;
  try {
    const [b, e] = await Promise.all(
      ["BTC-USD", "ETH-USD"].map((p) => fetch(`https://api.coinbase.com/v2/prices/${p}/spot`).then((r) => r.json())),
    );
    data = { btcPriceUsd: Number(b.data.amount), ethPriceUsd: Number(e.data.amount) };
  } catch {}
  if (!(data?.btcPriceUsd > 0 && data?.ethPriceUsd > 0)) {
    const k = await fetch("https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD").then((r) => r.json());
    data = { btcPriceUsd: Number(k.result.XXBTZUSD.c[0]), ethPriceUsd: Number(k.result.XETHZUSD.c[0]) };
  }
  if (!(data.btcPriceUsd > 0 && data.ethPriceUsd > 0)) throw new Error("Price feed unavailable");
  spotCache.at = Date.now();
  spotCache.data = data;
  return data;
}

async function relayQuote({ user, recipient, originChainId, originCurrency, amount }) {
  const headers = { "content-type": "application/json" };
  if (relayKey) headers["x-api-key"] = relayKey;
  const res = await fetch(relayKey ? RELAY_V3 : RELAY, {
    method: "POST",
    headers,
    body: JSON.stringify({
      user,
      recipient,
      originChainId,
      destinationChainId: 4663,
      originCurrency,
      destinationCurrency: ZERO_ADDR,
      amount: amount.toString(),
      tradeType: "EXACT_INPUT",
    }),
  });
  const body = await res.json();
  if (!res.ok || !body.details) {
    const err = new Error(body.message || "Relay quote failed");
    err.code = body.errorCode || "RELAY";
    throw err;
  }
  // /quote/v3 returns flat steps; the order flow reads the legacy items[] shape.
  body.steps = (body.steps || []).map((s) => (s.items ? s : {
    ...s,
    requestId: s.requestId || body.requestId,
    items: [{ status: s.status, data: s.data, check: s.check }],
  }));
  return body;
}

async function ethFromPaySource(sourceId, rawAmount) {
  const src = PAY_SOURCES[sourceId] || PAY_SOURCES.BTC;
  if (src.kind === "rh") {
    const { btcPriceUsd, ethPriceUsd } = await spotPrices();
    const usdVal = (Number(rawAmount) / 1e18) * ethPriceUsd;
    return {
      at: Date.now(),
      eth: rawAmount,
      inUsd: usdVal.toFixed(2),
      ethUsd: usdVal.toFixed(2),
      btcPriceUsd,
      ethPriceUsd,
      estimate: 1,
    };
  }

  const key = `${src.id}:${rawAmount.toString()}`;
  const hit = rateCache.get(key);
  if (hit && Date.now() - hit.at < 20_000) return hit;

  let q;
  try {
    q = await relayRateQuote(src, rawAmount);
  } catch (err) {
    if (err.code !== "RATE_LIMITED") throw err;
    return spotEstimate(src, rawAmount);
  }

  const ethOut = BigInt(q.details.currencyOut.amount);
  const inUsd = Number(q.details.currencyIn.amountUsd);
  const ethUsd = Number(q.details.currencyOut.amountUsd);
  const ethPriceUsd = ethUsd / (Number(ethOut) / 1e18 || 1);
  const btcPriceUsd = src.kind === "btc" ? inUsd / (Number(rawAmount) / 1e8 || 1) : (await spotPrices()).btcPriceUsd;

  const row = {
    at: Date.now(),
    eth: ethOut,
    inUsd: inUsd.toFixed(2),
    ethUsd: ethUsd.toFixed(2),
    btcPriceUsd,
    ethPriceUsd,
    estimate: q.details.timeEstimate || 1,
  };
  rateCache.set(key, row);
  return row;
}

const ESTIMATE_HAIRCUT = 0.99;

async function spotEstimate(src, rawAmount) {
  const { btcPriceUsd, ethPriceUsd } = await spotPrices();
  const units = Number(rawAmount) / 10 ** src.decimals;
  const inUsd = src.kind === "btc" ? units * btcPriceUsd : units;
  const ethUsd = inUsd * ESTIMATE_HAIRCUT;
  return {
    at: Date.now(),
    eth: BigInt(Math.floor((ethUsd / ethPriceUsd) * 1e18)),
    inUsd: inUsd.toFixed(2),
    ethUsd: ethUsd.toFixed(2),
    btcPriceUsd,
    ethPriceUsd,
    estimate: null,
    spotEstimate: true,
  };
}

async function relayRateQuote(src, rawAmount) {
  let q;
  if (src.kind === "btc") {
    let last;
    for (const user of RATE_USERS) {
      try {
        q = await relayQuote({
          user,
          recipient: RATE_RECIPIENT,
          originChainId: src.originChainId,
          originCurrency: src.originCurrency,
          amount: rawAmount,
        });
        break;
      } catch (err) {
        last = err;
        if (err.code !== "INSUFFICIENT_FUNDS") throw err;
      }
    }
    if (!q) throw last;
  } else {
    q = await relayQuote({
      user: RATE_EVM_USER,
      recipient: RATE_RECIPIENT,
      originChainId: src.originChainId,
      originCurrency: src.originCurrency,
      amount: rawAmount,
    });
  }
  return q;
}

const LADDER = [10_000_000_000_000_000n, 100_000_000_000_000_000n, 1_000_000_000_000_000_000n];

export async function getStockDepth(sym, ref) {
  const rungs = await routeLadder(sym, LADDER);
  const base = Number(rungs[0].amountOut) / 1e18 / 0.01;
  if (!base) return null;
  const shareUsd = ref.ethPriceUsd / base;
  return {
    symbol: sym,
    name: STOCKS[sym].name,
    address: STOCKS[sym].address,
    priceUsd: Number(shareUsd.toFixed(2)),
    priceSats: ref.btcPriceUsd > 0 ? Math.round((shareUsd / ref.btcPriceUsd) * 1e8) : 0,
    hops: rungs[0].hops.map((h) => h.fee),
    pool: rungs[0].hops[0].pool,
    ladder: rungs.map((r) => {
      const perEth = Number(r.amountOut) / 1e18 / (Number(r.ethIn) / 1e18);
      return {
        eth: Number(r.ethIn) / 1e18,
        shares: Number((Number(r.amountOut) / 1e18).toFixed(6)),
        impactPct: perEth > 0 ? Number(((1 - perEth / base) * 100).toFixed(2)) : null,
      };
    }),
  };
}

export async function getMarketsOverview() {
  if (boardCache.data && Date.now() - boardCache.at < 25_000) return boardCache.data;
  const ref = await spotPrices();
  const entries = await Promise.all(
    Object.keys(STOCKS).map((sym) => getStockDepth(sym, ref).catch(() => null)),
  );
  const data = {
    updatedAt: Date.now(),
    btcPriceUsd: Math.round(ref.btcPriceUsd),
    ethPriceUsd: Number(ref.ethPriceUsd.toFixed(2)),
    stocks: entries.filter(Boolean),
  };
  boardCache.at = Date.now();
  boardCache.data = data;
  return data;
}

export async function getLiveStockSwaps() {
  if (feedCache.items.length && Date.now() - feedCache.at < 20_000) return feedCache.items;
  try {
    const headRes = await rpcPost({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] });
    const head = BigInt(headRes.result);
    const swapTopic = keccak256(toHex("Swap(address,address,int256,int256,uint160,uint128,int24)"));
    const pools = [
      { sym: "NVDA", pool: "0x62AB521f71431f78ac374CdbadC6cda3c8916b6C", stockIs1: true, other: "WETH" },
      { sym: "TSLA", pool: "0xf4ACdAEEB7022862A763C9B1B885e11191c889E3", stockIs1: false, other: "USDG" },
      { sym: "SPY", pool: "0xDDCBBa3666f578E3F09516f21Ff85BFee859AB5e", stockIs1: true, other: "WETH" },
      { sym: "AAPL", pool: "0x8bb3514e2204E1cDF3Ac149EFEe7Ff04D91B719f", stockIs1: true, other: "WETH" },
      { sym: "COIN", pool: "0x6707aeAc7D0e519B083219d27BB427364363183A", stockIs1: true, other: "WETH" },
    ];
    const getLogs = (from, to, id = 1) => rpcPost({
      jsonrpc: "2.0",
      id,
      method: "eth_getLogs",
      params: [{
        address: pools.map((p) => p.pool),
        fromBlock: "0x" + from.toString(16),
        toBlock: "0x" + to.toString(16),
        topics: [swapTopic],
      }],
    }).then((r) => r.result || []);
    let logs;
    try {
      logs = await getLogs(head - 2500n, head);
    } catch {
      const SPAN = 100n;
      const windows = Array.from({ length: 25 }, (_, i) => head - SPAN * BigInt(i + 1) + 1n);
      const chunks = await Promise.all(windows.map((from, i) => getLogs(from, from + SPAN - 1n, i).catch(() => [])));
      logs = chunks.reverse().flat();
    }
    const poolMap = new Map(pools.map((p) => [p.pool.toLowerCase(), p]));
    const items = logs
      .slice(-12)
      .reverse()
      .map((l) => {
        const meta = poolMap.get(l.address.toLowerCase());
        const a0 = BigInt.asIntN(256, BigInt("0x" + l.data.slice(2, 66)));
        const a1 = BigInt.asIntN(256, BigInt("0x" + l.data.slice(66, 130)));
        const stockDelta = meta?.stockIs1 ? a1 : a0;
        const otherDelta = meta?.stockIs1 ? a0 : a1;
        const side = stockDelta < 0n ? "BUY" : "SELL";
        const shares = Number(stockDelta < 0n ? -stockDelta : stockDelta) / 1e18;
        const otherAbs = Number(otherDelta < 0n ? -otherDelta : otherDelta) / (meta?.other === "USDG" ? 1e6 : 1e18);
        return {
          symbol: meta?.sym || "STOCK",
          side,
          shares: Number(shares.toFixed(4)),
          paid: otherAbs,
          paidIn: meta?.other || "WETH",
          txHash: l.transactionHash,
          block: Number(BigInt(l.blockNumber)),
          recipient: "0x" + l.topics[2].slice(26),
        };
      })
      .filter((x) => x.shares >= 0.001);
    const blocks = [...new Set(items.map((x) => x.block))];
    if (blocks.length) {
      const stamps = await rpcBatch(blocks.map((b, i) => ({
        jsonrpc: "2.0", id: i, method: "eth_getBlockByNumber", params: ["0x" + b.toString(16), false],
      }))).catch(() => new Map());
      const at = new Map(blocks.map((b, i) => [b, Number(BigInt(stamps.get(i)?.result?.timestamp || "0x0"))]));
      for (const x of items) x.timestamp = at.get(x.block) || null;
    }
    feedCache.at = Date.now();
    feedCache.items = items;
    return items;
  } catch {
    return feedCache.items;
  }
}

export function enrichFills(swaps, overview) {
  return swaps.map((x) => {
    const usd = x.paidIn === "USDG" ? x.paid : x.paid * overview.ethPriceUsd;
    const sats = overview.btcPriceUsd > 0 ? Math.round((usd / overview.btcPriceUsd) * 1e8) : 0;
    return {
      ...x,
      valueUsd: Number(usd.toFixed(2)),
      valueSats: sats,
      priceSats: x.shares > 0 ? Math.round(sats / x.shares) : 0,
    };
  });
}

export function config(env = {}) {
  const router = env.ZOXTI_ROUTER || ZERO_ADDR;
  const token = env.TOKEN_ADDRESS || ZERO_ADDR;
  return {
    routerAddress: router,
    routerDeployed: router !== ZERO_ADDR,
    // Bridged orders into CREATE2 vaults need a keeper to call settleOrder; off until one exists.
    orderVaults: router !== ZERO_ADDR && env.ORDER_VAULTS === "1",
    tokenAddress: token !== ZERO_ADDR ? token : null,
  };
}

export async function computeQuote({ symbol, source, rawAmount, routerAddress, restricted = false, country = "" }) {
  const src = PAY_SOURCES[source] || PAY_SOURCES.BTC;
  const rate = await ethFromPaySource(src.id, rawAmount);
  const route = await bestRoute(symbol, rate.eth);
  const shareCount = Number(route.amountOut) / 1e18;
  const impliedShareUsd = shareCount > 0 ? Number(rate.ethUsd) / shareCount : 0;
  const impliedShareSats = rate.btcPriceUsd > 0 ? Math.round((impliedShareUsd / rate.btcPriceUsd) * 1e8) : 0;
  return {
    source: src.id,
    amountIn: rawAmount.toString(),
    sats: src.id === "BTC" ? rawAmount.toString() : Math.round((Number(rate.inUsd) / rate.btcPriceUsd) * 1e8).toString(),
    ethOut: rate.eth.toString(),
    btcUsd: rate.inUsd,
    inUsd: rate.inUsd,
    ethUsd: rate.ethUsd,
    impliedShareUsd: impliedShareUsd.toFixed(2),
    impliedShareSats,
    relayEstimate: rate.estimate,
    spotEstimate: !!rate.spotEstimate,
    quotedAt: rate.at,
    feeBps: 50,
    partnerSplitBps: 5000,
    restricted,
    country: country || null,
    routerAddress: routerAddress !== ZERO_ADDR ? routerAddress : FALLBACK_ROUTER,
    ...stockView(symbol, route),
  };
}

const routerCache = { at: 0, key: "", data: null };
const ROUTER_READS = [
  "projectToken", "discountMinBalance", "partnerBoostMinBalance", "feeBps", "partnerShareBps",
  "boostedShareBps", "totalOrdersSettled", "totalEthRouted", "totalPartnerEthPaid",
];

export async function getRouterState(env) {
  const { routerAddress, routerDeployed } = config(env);
  if (!routerDeployed) return null;
  if (routerCache.data && routerCache.key === routerAddress && Date.now() - routerCache.at < 30_000) return routerCache.data;
  const res = await rpcBatch(ROUTER_READS.map((fn, i) => ({
    jsonrpc: "2.0", id: i, method: "eth_call",
    params: [{ to: routerAddress, data: encodeFunctionData({ abi: ZOXTI_ROUTER_ABI, functionName: fn }) }, "latest"],
  })));
  const word = (i) => BigInt(res.get(i)?.result && res.get(i).result !== "0x" ? res.get(i).result : "0x0");
  const data = {
    address: routerAddress,
    projectToken: "0x" + word(0).toString(16).padStart(40, "0"),
    discountMinBalance: word(1).toString(),
    partnerBoostMinBalance: word(2).toString(),
    feeBps: Number(word(3)),
    partnerShareBps: Number(word(4)),
    boostedShareBps: Number(word(5)),
    totalOrdersSettled: Number(word(6)),
    totalEthRouted: Number(word(7)) / 1e18,
    totalPartnerEthPaid: Number(word(8)) / 1e18,
  };
  data.tokenLinked = data.projectToken !== ZERO_ADDR;
  routerCache.at = Date.now();
  routerCache.key = routerAddress;
  routerCache.data = data;
  return data;
}

async function saveOrder(env, id, record) {
  orderStore.set(id.toLowerCase(), record);
  if (env.ORDERS) await env.ORDERS.put(id.toLowerCase(), JSON.stringify(record), { expirationTtl: 60 * 60 * 24 * 30 });
}

async function loadOrderRecord(env, id) {
  const hit = orderStore.get(id.toLowerCase());
  if (hit) return hit;
  if (env.ORDERS) {
    const raw = await env.ORDERS.get(id.toLowerCase());
    if (raw) return JSON.parse(raw);
  }
  return null;
}

export async function getOrder(env, id) {
  const record = await loadOrderRecord(env, id);
  if (!record) return null;
  let relay = null;
  if (record.requestId) {
    try {
      const r = await fetch(`https://api.relay.link/intents/status/v3?requestId=${record.requestId}`);
      if (r.ok) relay = await r.json();
    } catch {}
  }
  const watch = record.vault || record.recipient;
  const calls = [
    { jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [watch, "latest"] },
    {
      jsonrpc: "2.0", id: 2, method: "eth_call",
      params: [{ to: record.stock, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [record.recipient] }) }, "latest"],
    },
  ];
  const chain = await rpcBatch(calls).catch(() => new Map());
  const vaultWei = BigInt(chain.get(1)?.result || "0x0");
  const stockNow = BigInt(chain.get(2)?.result || "0x0");
  const stockBefore = BigInt(record.stockBefore || "0");
  const received = stockNow > stockBefore ? stockNow - stockBefore : 0n;
  const relayStatus = relay?.status || (record.requestId ? "waiting" : null);
  const stations = [
    { id: "sent", label: `You send ${record.sourceLabel}`, done: ["pending", "success", "delayed"].includes(relayStatus) || received > 0n, tx: relay?.inTxHashes?.[0] || null },
    { id: "landed", label: record.vault ? "Lands in your order vault on Robinhood Chain" : "ETH lands on Robinhood Chain", done: relayStatus === "success" || received > 0n || (!!record.vault && vaultWei > 0n), tx: relay?.txHashes?.[0] || null },
    { id: "settled", label: "Stocks arrive in your wallet", done: received > 0n, tx: record.settleTxHash || null },
  ];
  return {
    id,
    ...record,
    relayStatus,
    refunded: relayStatus === "refund",
    failed: relayStatus === "failure",
    vaultBalanceWei: vaultWei.toString(),
    receivedWei: received.toString(),
    received: Number(received) / 1e18,
    stations,
  };
}

function stockView(symbol, route) {
  return {
    symbol,
    name: route.market.name,
    address: route.market.address,
    decimals: route.market.decimals,
    stockOut: route.amountOut.toString(),
    minOut: route.minOut.toString(),
    hops: route.hops.map((h) => ({
      fee: h.fee,
      tokenIn: h.tokenIn,
      tokenOut: h.tokenOut,
      pool: h.pool,
    })),
  };
}

export async function handleApi(request, env = {}) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/v1/")) return null;
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type",
        "access-control-allow-methods": "GET,POST",
      },
    });
  }

  const country = countryOf(request);
  const restricted = BLOCKED.has(country);
  const { routerAddress, routerDeployed, orderVaults, tokenAddress } = config(env);

  try {
    if (url.pathname === "/v1/markets" && request.method === "GET") {
      const [overview, swaps] = await Promise.all([getMarketsOverview(), getLiveStockSwaps()]);
      return json({
        ...overview,
        routerAddress: routerDeployed ? routerAddress : FALLBACK_ROUTER,
        zoxtiRouterDeployed: routerDeployed,
        tokenAddress,
        paySources: Object.values(PAY_SOURCES),
        recentSwaps: enrichFills(swaps, overview),
      });
    }

    if (url.pathname === "/v1/quote" && request.method === "GET") {
      const symbol = (url.searchParams.get("symbol") || "NVDA").toUpperCase();
      if (!STOCKS[symbol]) return json({ error: "Unknown stock ticker." }, 400);
      const source = (url.searchParams.get("source") || "BTC").toUpperCase();
      const src = PAY_SOURCES[source] || PAY_SOURCES.BTC;
      let rawAmount;
      try {
        rawAmount = BigInt(url.searchParams.get("amount") || url.searchParams.get("sats") || src.presets[1].amount);
      } catch {
        return json({ error: "Invalid amount." }, 400);
      }
      if (rawAmount <= 0n) return json({ error: "Enter a positive amount." }, 400);
      return json(await computeQuote({ symbol, source: src.id, rawAmount, routerAddress, restricted, country }));
    }

    const orderMatch = url.pathname.match(/^\/v1\/order\/(0x[0-9a-fA-F]{40}|0x[0-9a-fA-F]{64})$/);
    if (orderMatch && request.method === "GET") {
      const order = await getOrder(env, orderMatch[1]);
      if (!order) return json({ error: "No order with this id." }, 404);
      return json(order);
    }

    if (url.pathname === "/v1/sell-quote" && request.method === "GET") {
      const symbol = (url.searchParams.get("symbol") || "NVDA").toUpperCase();
      if (!STOCKS[symbol]) return json({ error: "Unknown stock ticker." }, 400);
      let sharesWei;
      try {
        sharesWei = BigInt(url.searchParams.get("sharesWei") || "1000000000000000000");
      } catch {
        return json({ error: "Invalid share amount." }, 400);
      }
      if (sharesWei <= 0n) return json({ error: "Enter a positive share amount." }, 400);

      const [sellRoute, ref] = await Promise.all([
        bestSellRoute(symbol, sharesWei),
        spotPrices(),
      ]);
      const ethOutNum = Number(sellRoute.amountOut) / 1e18;
      const usdOut = ethOutNum * ref.ethPriceUsd;
      const satsOut = ref.btcPriceUsd > 0 ? Math.round((usdOut / ref.btcPriceUsd) * 1e8) : 0;

      return json({
        symbol,
        name: STOCKS[symbol].name,
        stockAddress: STOCKS[symbol].address,
        sharesWei: sharesWei.toString(),
        ethOut: sellRoute.amountOut.toString(),
        minEthOut: sellRoute.minOut.toString(),
        usdOut: usdOut.toFixed(2),
        satsOut,
        hops: sellRoute.hops.map((h) => ({ fee: h.fee, pool: h.pool, tokenIn: h.tokenIn, tokenOut: h.tokenOut })),
      });
    }

    if (url.pathname === "/v1/portfolio" && request.method === "GET") {
      const address = url.searchParams.get("address") || "";
      if (!isEvm(address)) return json({ error: "Provide a valid 0x address." }, 400);
      const syms = Object.keys(STOCKS);
      const calls = [
        { jsonrpc: "2.0", id: 0, method: "eth_getBalance", params: [address, "latest"] },
        {
          jsonrpc: "2.0",
          id: 1,
          method: "eth_call",
          params: [{ to: USDG, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] }) }, "latest"],
        },
      ];
      syms.forEach((sym, i) => {
        calls.push({
          jsonrpc: "2.0",
          id: i + 2,
          method: "eth_call",
          params: [{
            to: STOCKS[sym].address,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] }),
          }, "latest"],
        });
      });

      const [byId, overview] = await Promise.all([rpcBatch(calls), getMarketsOverview()]);
      const priceMap = new Map(overview.stocks.map((s) => [s.symbol, s]));
      const ethWei = BigInt(byId.get(0)?.result || "0x0");
      const usdgRaw = BigInt(byId.get(1)?.result || "0x0");

      const holdings = [];
      let totalUsd = (Number(ethWei) / 1e18) * overview.ethPriceUsd + Number(usdgRaw) / 1e6;

      syms.forEach((sym, i) => {
        const raw = BigInt(byId.get(i + 2)?.result || "0x0");
        const shares = Number(raw) / 1e18;
        const m = priceMap.get(sym);
        const usdVal = shares * (m?.priceUsd || 0);
        const satsVal = Math.round(shares * (m?.priceSats || 0));
        if (raw > 0n) totalUsd += usdVal;
        holdings.push({
          symbol: sym,
          name: STOCKS[sym].name,
          address: STOCKS[sym].address,
          balanceWei: raw.toString(),
          shares: Number(shares.toFixed(6)),
          priceUsd: m?.priceUsd || 0,
          priceSats: m?.priceSats || 0,
          valueUsd: Number(usdVal.toFixed(2)),
          valueSats: satsVal,
        });
      });

      return json({
        address,
        ethBalanceWei: ethWei.toString(),
        ethBalance: Number((Number(ethWei) / 1e18).toFixed(5)),
        usdgBalance: Number((Number(usdgRaw) / 1e6).toFixed(2)),
        totalUsd: Number(totalUsd.toFixed(2)),
        totalSats: overview.btcPriceUsd > 0 ? Math.round((totalUsd / overview.btcPriceUsd) * 1e8) : 0,
        holdings,
      });
    }

    if ((url.pathname === "/v1/deposit" || url.pathname === "/v1/swap" || url.pathname === "/v1/sell" || url.pathname === "/v1/order/settle") && restricted) {
      return json({
        error: "Stock tokens are not offered in this country.",
        country,
      }, 451);
    }

    if (url.pathname === "/v1/deposit" && request.method === "POST") {
      const body = await request.json();
      const symbol = String(body.symbol || "NVDA").toUpperCase();
      if (!STOCKS[symbol]) return json({ error: "Choose a supported stock ticker." }, 400);
      const source = String(body.source || "BTC").toUpperCase();
      const src = PAY_SOURCES[source] || PAY_SOURCES.BTC;
      let rawAmount;
      try {
        rawAmount = BigInt(body.amount || body.sats);
      } catch {
        return json({ error: "Enter a valid amount." }, 400);
      }
      if (rawAmount <= 0n) return json({ error: "Enter a positive amount." }, 400);
      if (!isEvm(body.recipient)) return json({ error: "The Robinhood Chain destination has to be a 0x address." }, 400);
      const referrer = isEvm(body.referrer) ? body.referrer : ZERO_ADDR;

      if (src.kind === "rh") {
        const route = await bestRoute(symbol, rawAmount);
        const tx = buildSwap({
          hops: route.hops,
          minOut: route.minOut,
          value: rawAmount,
          stock: route.market.address,
          referrer,
          recipient: body.recipient,
          routerAddress,
        });
        return json({
          mode: "direct-rh-swap",
          source: src.id,
          amountIn: rawAmount.toString(),
          ethOut: rawAmount.toString(),
          recipient: body.recipient,
          referrer,
          tx,
          ...stockView(symbol, route),
        });
      }

      const sender = src.kind === "btc" ? String(body.btcAddress || "").trim() : String(body.evmSender || body.recipient).trim();
      if (src.kind === "btc" && !isBtc(sender)) {
        return json({ error: "Enter the Bitcoin address sending the BTC." }, 400);
      }
      if (src.kind === "evm" && !isEvm(sender)) {
        return json({ error: "Enter a valid 0x sender address." }, 400);
      }

      // First quote to get expected ETH & minOut
      const preview = await relayQuote({
        user: sender,
        recipient: body.recipient,
        originChainId: src.originChainId,
        originCurrency: src.originCurrency,
        amount: rawAmount,
      });
      const eth = BigInt(preview.details.currencyOut.amount);
      const route = await bestRoute(symbol, eth);

      let bridgeRecipient = body.recipient;
      let orderTicket = null;
      if (orderVaults) {
        const userSalt = keccak256(toHex(`${body.recipient}:${symbol}:${Date.now()}`));
        const predCall = encodeFunctionData({
          abi: ZOXTI_ROUTER_ABI,
          functionName: "predictOrderAddress",
          args: [body.recipient, route.market.address, route.minOut, referrer, userSalt],
        });
        const predRes = await rpcBatch([{ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: routerAddress, data: predCall }, "latest"] }]);
        const rawPred = predRes.get(1)?.result;
        if (rawPred && rawPred.length >= 66) {
          bridgeRecipient = "0x" + rawPred.slice(26, 66);
          const settleTx = {
            to: routerAddress,
            data: encodeFunctionData({
              abi: ZOXTI_ROUTER_ABI,
              functionName: "settleOrder",
              args: [
                body.recipient,
                route.market.address,
                route.minOut,
                referrer,
                userSalt,
                route.hops[0].pool,
                route.hops[1]?.pool || ZERO_ADDR,
              ],
            }),
            value: "0",
          };
          orderTicket = {
            orderAddress: bridgeRecipient,
            buyer: body.recipient,
            symbol,
            stock: route.market.address,
            minOut: route.minOut.toString(),
            referrer,
            userSalt,
            pool1: route.hops[0].pool,
            pool2: route.hops[1]?.pool || ZERO_ADDR,
            settleTx,
          };
          orderStore.set(bridgeRecipient.toLowerCase(), orderTicket);
        }
      }

      const finalQuote = bridgeRecipient.toLowerCase() === body.recipient.toLowerCase()
        ? preview
        : await relayQuote({
            user: sender,
            recipient: bridgeRecipient,
            originChainId: src.originChainId,
            originCurrency: src.originCurrency,
            amount: rawAmount,
          });

      const stepItem = finalQuote.steps?.[0]?.items?.[0]?.data || {};
      const swapTx = buildSwap({
        hops: route.hops,
        minOut: route.minOut,
        value: eth,
        stock: route.market.address,
        referrer,
        recipient: body.recipient,
        routerAddress,
      });

      const requestId = finalQuote.steps?.find((s) => s.requestId)?.requestId || null;
      const before = await rpcBatch([{
        jsonrpc: "2.0", id: 1, method: "eth_call",
        params: [{ to: route.market.address, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [body.recipient] }) }, "latest"],
      }]).catch(() => new Map());
      const orderId = orderTicket ? bridgeRecipient : requestId;
      if (orderId) {
        await saveOrder(env, orderId, {
          createdAt: Date.now(),
          symbol,
          stock: route.market.address,
          source: src.id,
          sourceLabel: src.kind === "btc" ? "BTC" : src.unit,
          amountIn: rawAmount.toString(),
          decimalsIn: src.decimals,
          expectedOut: route.amountOut.toString(),
          minOut: route.minOut.toString(),
          recipient: body.recipient,
          vault: orderTicket ? bridgeRecipient : null,
          requestId,
          stockBefore: BigInt(before.get(1)?.result || "0x0").toString(),
          ethExpected: eth.toString(),
          manualSwap: !orderTicket,
        });
      }

      return json({
        orderId,
        steps: (finalQuote.steps || []).map((s) => ({
          id: s.id,
          kind: s.kind,
          action: s.action,
          description: s.description,
          items: (s.items || []).map((it) => ({ data: it.data })),
        })),
        source: src.id,
        sats: rawAmount.toString(),
        amountIn: rawAmount.toString(),
        ethOut: eth.toString(),
        btcUsd: finalQuote.details.currencyIn.amountUsd,
        ethUsd: finalQuote.details.currencyOut.amountUsd,
        relayEstimate: finalQuote.details.timeEstimate,
        requestId,
        psbt: stepItem.psbt || null,
        evmTx: stepItem.to ? { chainId: stepItem.chainId, to: stepItem.to, data: stepItem.data, value: stepItem.value } : null,
        recipient: body.recipient,
        bridgeRecipient,
        orderTicket,
        swapTx,
        ...stockView(symbol, route),
      });
    }

    if (url.pathname === "/v1/swap" && request.method === "GET") {
      const symbol = (url.searchParams.get("symbol") || "NVDA").toUpperCase();
      if (!STOCKS[symbol]) return json({ error: "Unknown stock ticker." }, 400);
      const recipient = url.searchParams.get("recipient") || "";
      if (!isEvm(recipient)) return json({ error: "The Robinhood Chain address has to be a 0x address." }, 400);
      const referrer = isEvm(url.searchParams.get("referrer")) ? url.searchParams.get("referrer") : ZERO_ADDR;
      let wei;
      try {
        wei = BigInt(url.searchParams.get("wei") || "0");
      } catch {
        return json({ error: "Bad ETH amount." }, 400);
      }
      if (wei < 500_000_000_000_000n) return json({ error: "At least 0.0005 ETH is needed for the swap." }, 400);
      const route = await bestRoute(symbol, wei);
      const tx = buildSwap({
        hops: route.hops,
        minOut: route.minOut,
        value: wei,
        stock: route.market.address,
        referrer,
        recipient,
        routerAddress,
      });
      return json({ recipient, referrer, ...stockView(symbol, route), tx });
    }

    if (url.pathname === "/v1/sell" && request.method === "GET") {
      const symbol = (url.searchParams.get("symbol") || "NVDA").toUpperCase();
      if (!STOCKS[symbol]) return json({ error: "Unknown stock ticker." }, 400);
      const seller = url.searchParams.get("seller") || "";
      if (!isEvm(seller)) return json({ error: "Provide a valid 0x wallet address." }, 400);
      const referrer = isEvm(url.searchParams.get("referrer")) ? url.searchParams.get("referrer") : ZERO_ADDR;
      let sharesWei;
      try {
        sharesWei = BigInt(url.searchParams.get("sharesWei") || "0");
      } catch {
        return json({ error: "Invalid share amount." }, 400);
      }
      if (sharesWei <= 0n) return json({ error: "Enter a positive share amount." }, 400);

      const route = await bestSellRoute(symbol, sharesWei);
      const tx = buildSellSwap({
        hops: route.hops,
        minOut: route.minOut,
        stockIn: sharesWei,
        stock: STOCKS[symbol].address,
        referrer,
        recipient: seller,
        routerAddress,
      });
      const approveData = encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [tx.spender, sharesWei],
      });

      return json({
        symbol,
        stockAddress: STOCKS[symbol].address,
        sharesWei: sharesWei.toString(),
        ethOut: route.amountOut.toString(),
        minEthOut: route.minOut.toString(),
        spender: tx.spender,
        approveTx: { to: STOCKS[symbol].address, data: approveData, value: "0" },
        sellTx: tx,
      });
    }

    if (url.pathname === "/v1/partner" && request.method === "GET") {
      const address = url.searchParams.get("address") || "";
      if (!isEvm(address)) return json({ error: "Enter a 0x partner address." }, 400);
      let earnedWei = 0n;
      let volumeWei = 0n;
      if (routerAddress && routerAddress !== ZERO_ADDR) {
        const calls = [
          {
            jsonrpc: "2.0",
            id: 1,
            method: "eth_call",
            params: [{ to: routerAddress, data: encodeFunctionData({ abi: ZOXTI_ROUTER_ABI, functionName: "partnerEarnedWei", args: [address] }) }, "latest"],
          },
          {
            jsonrpc: "2.0",
            id: 2,
            method: "eth_call",
            params: [{ to: routerAddress, data: encodeFunctionData({ abi: ZOXTI_ROUTER_ABI, functionName: "partnerVolumeWei", args: [address] }) }, "latest"],
          },
        ];
        const res = await rpcBatch(calls);
        earnedWei = BigInt(res.get(1)?.result || "0x0");
        volumeWei = BigInt(res.get(2)?.result || "0x0");
      }
      return json({
        partner: address,
        routerAddress: routerAddress !== ZERO_ADDR ? routerAddress : FALLBACK_ROUTER,
        feeBps: 50,
        partnerShareBps: 5000,
        boostedShareBps: 7000,
        earnedWei: earnedWei.toString(),
        volumeWei: volumeWei.toString(),
      });
    }

    if (url.pathname === "/v1/holder" && request.method === "GET") {
      const address = url.searchParams.get("address") || "";
      if (!isEvm(address)) return json({ error: "Enter a 0x address." }, 400);
      const state = await getRouterState(env);
      if (!state?.tokenLinked) return json({ address, tokenLinked: false });
      const res = await rpcBatch([
        { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: state.projectToken, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] }) }, "latest"] },
        { jsonrpc: "2.0", id: 2, method: "eth_call", params: [{ to: routerAddress, data: encodeFunctionData({ abi: ZOXTI_ROUTER_ABI, functionName: "hasFeeDiscount", args: [address] }) }, "latest"] },
      ]);
      const balance = BigInt(res.get(1)?.result || "0x0");
      const feeFree = BigInt(res.get(2)?.result || "0x0") === 1n;
      const boosted = state.partnerBoostMinBalance !== "0" && balance >= BigInt(state.partnerBoostMinBalance);
      return json({
        address,
        tokenLinked: true,
        token: state.projectToken,
        balanceWei: balance.toString(),
        discountMinBalanceWei: state.discountMinBalance,
        partnerBoostMinBalanceWei: state.partnerBoostMinBalance,
        feeBps: feeFree ? 0 : state.feeBps,
        partnerShareBps: boosted ? state.boostedShareBps : state.partnerShareBps,
        boostedShareBps: state.boostedShareBps,
      });
    }

    return json({ error: "Not found." }, 404);
  } catch (err) {
    const status = err.code === "INSUFFICIENT_FUNDS" ? 400 : err.code === "RATE_LIMITED" ? 503 : 502;
    const error = err.code === "INSUFFICIENT_FUNDS"
      ? "That wallet does not have enough balance to cover this amount plus network fee."
      : err.code === "RATE_LIMITED"
        ? "Checkout is busy right now. Try again in a minute."
        : /destination transaction failed/i.test(err.message || "")
        ? "Relay cannot deliver to that 0x address. Use a regular wallet address, not a smart contract."
        : (err.message || "Quote failed.");
    return json({ error, code: err.code || null }, status);
  }
}

export async function handleRequest(request, env = {}, assets) {
  relayKey = env.RELAY_API_KEY || "";
  setRpcUrl(env.RH_RPC_URL);
  const api = await handleApi(request, env);
  if (api) return api;
  const page = await renderPage(request, env);
  if (page) return page;
  const file = await assets(request);
  if (file && file.status !== 404) return file;
  return renderNotFound();
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env, (r) => env.ASSETS.fetch(r));
  },
};
