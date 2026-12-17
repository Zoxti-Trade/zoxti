import { STOCKS, FALLBACK_ROUTER } from "./markets.js";
import {
  getMarketsOverview,
  getLiveStockSwaps,
  enrichFills,
  computeQuote,
  getOrder,
  getRouterState,
  config,
} from "./index.js";

const SITE = "https://zoxti.com";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const PONS = "https://ponsfamily.com/launchpad/0xa4b2e06f77f809ebfec0094af14c0a134968538b";
const X_URL = "https://x.com/usezoxti";
const GITHUB = "https://github.com/zoxti-trade/zoxti";
const TICKER = "$ZXTI";
const EXAMPLE_HOLDER = "0xdac1904d823f7d6bcaaf431ceee40c934fed321b";
const SOURCE_ORDER = ["BTC", "BASE_USDC", "ARB_USDT", "RH_ETH"];
const SOURCE_WORD = { BTC: "BTC", BASE_USDC: "USDC", ARB_USDT: "USDT", RH_ETH: "ETH" };
const DEFAULT_AMOUNT = { BTC: "0.01", BASE_USDC: "250", ARB_USDT: "250", RH_ETH: "0.1" };

const LARGE = "M6.566 14.2 A20 20 0 0 1 43.015 30.2 L21.6 30.2 L33.6 14.2 Z M41.434 33.8 A20 20 0 0 1 4.985 17.8 L26.4 17.8 L14.4 33.8 Z";

// ---------- formatting ----------

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const int = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
const usd = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (n, d = 4) => (Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: d });
const shareCount = (n) => num(n, n >= 1 ? 2 : 4);
const shortAddr = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
const feeLabel = (f) => f / 10000 + "%";
const utc = (ms) => new Date(ms).toISOString().slice(11, 16) + " UTC";

function ago(ts) {
  if (!ts) return "";
  const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
  if (s < 60) return s + "s ago";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  return Math.round(s / 3600) + "h ago";
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]).catch(() => null);
}

// ---------- shared pieces ----------

const [HALF_A, HALF_B] = LARGE.split(" M").map((d, i) => (i ? "M" + d : d));
export const splitMark = (size, cls = "") => `<svg class="mark split ${cls}" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true"><path class="a" fill="currentColor" d="${HALF_A}"/><path class="b" fill="currentColor" d="${HALF_B}"/></svg>`;
const mark = (size, cls = "") => `<svg class="mark ${cls}" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true"><path fill="currentColor" d="${LARGE}"/></svg>`;

export function zstep(at = 62, cls = "") {
  return `<div class="zstep ${cls}" aria-hidden="true"><svg width="100%" height="25"><line x1="0" y1="0.5" x2="${at}%" y2="0.5"/><svg x="${at}%" overflow="visible"><line x1="0" y1="0.5" x2="18" y2="24.5"/><line x1="18" y1="24.5" x2="4000" y2="24.5"/></svg></svg></div>`;
}

function nav(path) {
  const items = [["/markets", "Markets"], ["/sell", "Sell"], ["/portfolio", "Portfolio"], ["/partners", "Partners"], ["/docs", "Docs"]];
  const link = ([href, label]) => `<a href="${href}"${path.startsWith(href) ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<header class="nav wrap">
  <a class="lockup" href="/" aria-label="zoxti home">${mark(26)}<span>zoxti</span></a>
  <nav class="nav-main" aria-label="Main">${items.map(link).join("")}</nav>
  <a class="nav-token" href="/token">Token</a>
  <button class="nav-menu" type="button" aria-expanded="false" aria-controls="sheet">Menu</button>
</header>
<div class="sheet" id="sheet" hidden>
  <nav aria-label="Mobile">${[["/", "Buy"], ...items, ["/token", "Token"]].map(link).join("")}</nav>
</div>`;
}

function footer() {
  return `<footer class="foot">
  <div class="wrap">
    <div class="foot-cols">
      <div><h2>Product</h2><a href="/markets">Markets</a><a href="/sell">Sell</a><a href="/portfolio">Portfolio</a><a href="/partners">Partners</a></div>
      <div><h2>Developers</h2><a href="/docs">Docs</a><a href="/docs#api">API</a><a href="/token#contracts">Contracts</a><a href="${GITHUB}" rel="noopener">GitHub</a></div>
      <div><h2>Token</h2><a href="/token">${TICKER}</a><a href="${PONS}" rel="noopener">Pons</a><a href="${EXPLORER}/token/0xa4b2e06f77f809ebfec0094af14c0a134968538b" rel="noopener">Explorer</a></div>
      <div><h2>Zoxti</h2><a href="${X_URL}" rel="noopener">X @usezoxti</a><a href="/docs#regions">Restricted regions</a><a href="/docs#terms">Terms</a></div>
    </div>
    <div class="foot-ca">
      <span>Token contract</span>
      <button class="copy" type="button" data-copy="0xa4b2e06f77f809ebfec0094af14c0a134968538b"><code id="ca">0xa4b2e06f77f809ebfec0094af14c0a134968538b</code></button>
      <span>Robinhood Chain 4663</span>
      <a href="${EXPLORER}/token/0xa4b2e06f77f809ebfec0094af14c0a134968538b" rel="noopener">Explorer</a>
      <a href="${PONS}" rel="noopener">Pons</a>
      <a href="${X_URL}" rel="noopener">X</a>
    </div>
    <p class="foot-legal">Zoxti is non-custodial routing software, not a broker-dealer or issuer. Stock tokens are independent ERC-20 contracts on Robinhood Chain. Not offered to persons in the United States, Canada, the United Kingdom, Switzerland, Russia, Belarus or Ukraine.</p>
  </div>
</footer>`;
}

export const OG_PATHS = ["/", "/markets", "/sell", "/portfolio", "/partners", "/token", "/docs", ...Object.keys(STOCKS).map((s) => `/s/${s}`)];

export function ogName(path) {
  if (!OG_PATHS.includes(path)) return "home";
  return path === "/" ? "home" : path.slice(1).replace(/\//g, "-");
}

function layout({ path, title, description, body, page, data = {}, og = "" }) {
  const full = title === "zoxti" ? "zoxti — Buy stocks with Bitcoin" : `${title} — zoxti`;
  const cfg = { ca: "0xa4b2e06f77f809ebfec0094af14c0a134968538b", page, explorer: EXPLORER, chainId: 4663, ...data };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(full)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${SITE}${path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="zoxti">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(og || description)}">
<meta property="og:url" content="${SITE}${path}">
<meta property="og:image" content="${SITE}/assets/og/${ogName(path)}.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@usezoxti">
<meta name="theme-color" content="#0F3D2E">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/assets/fonts/Geologica.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/fonts/RedHatMono.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/zoxti.css">
</head>
<body data-page="${page}">
${nav(path)}
<main id="main">
${body}
</main>
${footer()}
<script>window.ZOXTI=${JSON.stringify(cfg).replace(/</g, "\\u003c")};</script>
<script src="/assets/app.js" defer></script>
</body>
</html>`;
}

function html(body, status = 200, cache = "public, max-age=15") {
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache } });
}

// ---------- converter ----------

function converter({ quote, symbol = "NVDA", source = "BTC", amount, standalone = true }) {
  const amt = amount || DEFAULT_AMOUNT[source];
  const out = quote ? shareCount(Number(quote.stockOut) / 1e18) : "…";
  const srcOpts = SOURCE_ORDER.map((id) => `<option value="${id}"${id === source ? " selected" : ""}>${SOURCE_WORD[id]}</option>`).join("");
  const stockOpts = Object.keys(STOCKS).map((s) => `<option value="${s}"${s === symbol ? " selected" : ""}>${s}</option>`).join("");
  return `<form class="sentence${standalone ? "" : " sentence-sm"}" id="converter" autocomplete="off">
  <label class="vh" for="cv-amount">Amount to pay</label>
  <span class="field"><input id="cv-amount" name="amount" inputmode="decimal" value="${esc(amt)}" size="${Math.max(2, String(amt).length)}"></span>
  <label class="vh" for="cv-source">Pay with</label>
  <span class="field pick"><select id="cv-source" name="source">${srcOpts}</select></span>
  <span class="verb">buys</span>
  <output class="field result" id="cv-out" for="cv-amount cv-source cv-symbol" aria-live="polite">${out}</output>
  <label class="vh" for="cv-symbol">Stock</label>
  <span class="field pick"><select id="cv-symbol" name="symbol">${stockOpts}</select></span>
</form>
${quoteMeta(quote)}
<div class="cta-row">
  <button class="btn" type="button" id="cv-go">Continue to payment</button>
  <p class="geo-line" id="cv-geo">Not offered in the US, Canada, the UK, Switzerland, Russia, Belarus or Ukraine.</p>
</div>
<section class="checkout" id="checkout" hidden aria-label="Payment"></section>`;
}

function quoteMeta(q) {
  if (!q) return `<p class="qmeta" id="cv-meta">Fetching a live quote from Relay and Robinhood Chain pools.</p>`;
  const route = [q.source === "RH_ETH" ? "ETH" : "Relay → ETH", ...q.hops.map((h) => feeLabel(h.fee) + " pool")].join(" → ");
  return `<p class="qmeta" id="cv-meta"><span>${esc(route)} → ${esc(q.symbol)}</span><span>1 ${esc(q.symbol)} = ${int(q.impliedShareSats)} sats (${usd(q.impliedShareUsd)})</span><span>fee 0.50% · 0% with ${TICKER}</span><span>min ${num(Number(q.minOut) / 1e18, 4)}</span><span data-age="${q.quotedAt}">quoted ${utc(q.quotedAt)}</span></p>`;
}

// ---------- blocks ----------

function board(overview) {
  if (!overview?.stocks?.length) return `<p class="empty">Pool prices could not be read just now. Reload in a few seconds.</p>`;
  const cells = overview.stocks.map((s) => {
    const impact = s.ladder?.[2]?.impactPct;
    return `<a class="cell" href="/s/${s.symbol}" data-pick="${s.symbol}">
  <span class="tk">${s.symbol}</span>
  <span class="sats">${int(s.priceSats)}<small> sats</small></span>
  <span class="usd">${usd(s.priceUsd)}</span>
  <span class="depth">${impact != null ? `1 ETH moves it ${num(impact, 2)}%` : ""}</span>
</a>`;
  }).join("");
  return `<div class="board" id="board">${cells}</div>
<p class="fig">Fig. 1 — Robinhood Chain stock-token prices from Uniswap v3 pools, ${utc(overview.updatedAt)}. BTC/USD ${int(overview.btcPriceUsd)}.</p>`;
}

function fills(list, limit = 8) {
  const rows = (list || []).slice(0, limit);
  if (!rows.length) return `<p class="empty">No fills in the last few minutes of blocks.</p>`;
  return `<ol class="ruled fills">${rows.map((f) => `<li>
  <span class="t">${esc(ago(f.timestamp))}</span>
  <span class="tk">${esc(f.symbol)}</span>
  <span class="side ${f.side === "BUY" ? "up" : "down"}">${f.side === "BUY" ? "bought" : "sold"}</span>
  <span class="n">${num(f.shares, 4)}</span>
  <span class="n">${int(f.priceSats)} sats/share</span>
  <a class="n" href="${EXPLORER}/tx/${esc(f.txHash)}" rel="noopener">${shortAddr(f.txHash)}</a>
</li>`).join("")}</ol>`;
}

function stations(list, live = false) {
  return `<ol class="stations${live ? " live" : ""}">${list.map((s, i) => `<li class="${s.done ? "done" : ""}" data-station="${s.id || i}">
  <span class="tick" aria-hidden="true"></span>
  <h3>${esc(s.label)}</h3>
  ${s.note ? `<p>${s.note}</p>` : ""}
  ${s.tx ? `<a class="mono" href="${s.tx.startsWith("http") ? s.tx : EXPLORER + "/tx/" + s.tx}" rel="noopener">${shortAddr(s.tx.replace(/^.*\//, ""))}</a>` : ""}
  ${live ? `<span class="state mono">${s.done ? "done" : "waiting"}</span>` : ""}
</li>`).join("")}</ol>`;
}

// ---------- pages ----------

async function homePage(env, url) {
  const symbol = STOCKS[(url.searchParams.get("stock") || "").toUpperCase()] ? url.searchParams.get("stock").toUpperCase() : "NVDA";
  const { routerAddress, routerDeployed, orderVaults } = config(env);
  const [overview, swaps, quote] = await Promise.all([
    withTimeout(getMarketsOverview(), 6000),
    withTimeout(getLiveStockSwaps(), 4000),
    withTimeout(computeQuote({ symbol, source: "BTC", rawAmount: 1_000_000n, routerAddress }), 5000),
  ]);
  const list = overview ? enrichFills(swaps || [], overview) : [];
  const out = quote ? num(Number(quote.stockOut) / 1e18, 2) : "";
  const body = `
<section class="hero wrap">
  <h1>Buy ${esc(STOCKS[symbol].name === "S&P 500 ETF" ? "the S&P 500" : STOCKS[symbol].name)} with Bitcoin.</h1>
  ${converter({ quote, symbol })}
</section>
${zstep(58)}
<section class="wrap split">
  <div class="split-text">
    <h2>Ten US stocks, priced in sats.</h2>
    <p>Each stock token trades in its own Uniswap v3 pool on Robinhood Chain. Zoxti reads the pools directly and shows what one share costs in satoshis and dollars, and how far a 1 ETH order would move the price.</p>
    <a class="link" href="/markets">All markets</a>
  </div>
  <div class="split-fig">${board(overview)}</div>
</section>
${zstep(34)}
<section class="wrap">
  <h2 class="h-sec">How an order moves</h2>
  ${stations([
    { label: "You send BTC", note: "Sign once in your Bitcoin wallet. Relay bridges it to ETH on Robinhood Chain, usually in 10 to 30 minutes for one confirmation." },
    { label: orderVaults ? "Lands in your order vault" : "ETH lands on Robinhood Chain", note: orderVaults ? `A one-time address computed by <a href="${EXPLORER}/address/${routerAddress}" rel="noopener">ZoxtiRouter</a> for this order only. Nobody else can move it.` : "Delivered to the 0x address you enter. You keep the key." },
    { label: "Stocks arrive in your wallet", note: orderVaults ? "The router swaps through the deepest pool and sends the shares to you. If the price moved past your minimum, the ETH is refunded instead." : routerDeployed ? `One transaction through <a href="${EXPLORER}/address/${routerAddress}" rel="noopener">ZoxtiRouter</a> swaps the ETH into the stock through the deepest pool. The tracker prepares it for you.` : "One transaction swaps the ETH into the stock through the deepest pool. The tracker prepares it for you." },
  ])}
</section>
${zstep(70)}
<section class="wrap split">
  <div class="split-text">
    <h2>Recent fills</h2>
    <p>Real swaps from the NVDA, TSLA, SPY, AAPL and COIN pools in the latest blocks.</p>
  </div>
  <div class="split-fig" id="fills">${fills(list)}</div>
</section>
${routerDeployed ? `<section class="forest">
  <div class="wrap split">
    <div class="split-text">
      <h2>Share a link. Earn 0.25% of every order it brings, paid in the same transaction.</h2>
    </div>
    <div class="split-fig">${partnerBuilder()}</div>
  </div>
</section>` : ""}`;
  return layout({
    path: "/",
    title: "zoxti",
    page: "home",
    description: "Pay with Bitcoin, USDC or USDT and receive tokenized US stocks like NVDA, TSLA and SPY on Robinhood Chain. Live quotes, prices in sats, one-click sell.",
    og: quote ? `0.01 BTC buys ${out} ${symbol}` : "",
    data: { symbol, routerDeployed, ref: url.searchParams.get("ref") || null },
    body,
  });
}

function partnerBuilder() {
  return `<form class="builder" id="builder" autocomplete="off">
  <label for="pb-addr">Your Robinhood Chain address</label>
  <input id="pb-addr" name="address" placeholder="0x…" spellcheck="false">
  <output id="pb-link" class="mono">zoxti.com/?ref=0x…</output>
  <button class="btn btn-mint" type="button" id="pb-copy" disabled>Copy link</button>
  <p class="mono" id="pb-stats"></p>
</form>`;
}

async function marketsPage() {
  const overview = await withTimeout(getMarketsOverview(), 7000);
  const rows = (overview?.stocks || []).map((s) => `<tr>
  <th scope="row"><a href="/s/${s.symbol}">${s.symbol}</a></th>
  <td>${esc(s.name)}</td>
  <td class="n">${int(s.priceSats)}</td>
  <td class="n">${usd(s.priceUsd)}</td>
  ${(s.ladder || []).slice(1).map((r) => `<td class="n">${r.impactPct == null ? "—" : num(r.impactPct, 2) + "%"}</td>`).join("")}
  <td class="n">${s.hops.map(feeLabel).join(" + ")}</td>
</tr>`).join("");
  const body = `
<section class="wrap page-head">
  <h1>Markets</h1>
  <p class="lede">Every stock token Zoxti routes, read live from its Uniswap v3 pools on Robinhood Chain. Price impact is the extra cost of a larger order compared with a 0.01 ETH order.</p>
</section>
${zstep(40)}
<section class="wrap">
  ${overview ? `<div class="table-wrap"><table class="data">
    <thead><tr><th scope="col">Ticker</th><th scope="col">Name</th><th scope="col" class="n">Sats</th><th scope="col" class="n">USD</th><th scope="col" class="n">Impact 0.1 ETH</th><th scope="col" class="n">Impact 1 ETH</th><th scope="col" class="n">Pool fees</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  <p class="fig">Fig. 1 — Prices from pool state at ${utc(overview.updatedAt)}, BTC/USD ${int(overview.btcPriceUsd)}, ETH/USD ${int(overview.ethPriceUsd)}. Routing fee 0.50% included.</p>` : `<p class="empty">Pool prices could not be read just now. Reload in a few seconds.</p>`}
</section>`;
  return layout({ path: "/markets", title: "Markets", page: "markets", description: "Live prices in sats and dollars for NVDA, TSLA, SPY, AAPL, QQQ, MSFT, AMZN, META, GOOGL and COIN stock tokens on Robinhood Chain.", body });
}

async function stockPage(env, sym) {
  const s = STOCKS[sym];
  const { routerAddress } = config(env);
  const [overview, swaps, quote] = await Promise.all([
    withTimeout(getMarketsOverview(), 6000),
    withTimeout(getLiveStockSwaps(), 4000),
    withTimeout(computeQuote({ symbol: sym, source: "BTC", rawAmount: 1_000_000n, routerAddress }), 5000),
  ]);
  const m = overview?.stocks.find((x) => x.symbol === sym);
  const mine = overview ? enrichFills((swaps || []).filter((f) => f.symbol === sym), overview) : [];
  const body = `
<section class="wrap stock-head">
  <p class="stock-name">${esc(s.name)}</p>
  <h1 class="ticker">${sym}</h1>
  ${m ? `<p class="price"><span class="sats">${int(m.priceSats)} sats</span><span class="usd">${usd(m.priceUsd)}</span></p>` : ""}
</section>
<section class="wrap">${converter({ quote, symbol: sym, standalone: false })}</section>
${zstep(52)}
<section class="wrap split">
  <div class="split-text"><h2>Depth</h2><p>What each order size receives through the best route right now, after the 0.50% routing fee.</p></div>
  <div class="split-fig">${m ? `<table class="data"><thead><tr><th scope="col">Pay</th><th scope="col" class="n">Receive</th><th scope="col" class="n">Price impact</th></tr></thead><tbody>${m.ladder.map((r) => `<tr><td>${r.eth} ETH</td><td class="n">${num(r.shares, 4)} ${sym}</td><td class="n">${r.impactPct == null ? "—" : num(r.impactPct, 2) + "%"}</td></tr>`).join("")}</tbody></table>
  <p class="fig">Fig. 1 — Route ${m.hops.map(feeLabel).join(" + ")} pool, first pool <a href="${EXPLORER}/address/${m.pool}" rel="noopener">${shortAddr(m.pool)}</a>.</p>` : `<p class="empty">Pool state unavailable. Reload in a few seconds.</p>`}</div>
</section>
${mine.length ? `${zstep(28)}<section class="wrap split"><div class="split-text"><h2>Recent fills</h2></div><div class="split-fig">${fills(mine)}</div></section>` : ""}
${zstep(66)}
<section class="wrap split">
  <div class="split-text"><h2>Contract</h2></div>
  <div class="split-fig"><p class="mono"><a href="${EXPLORER}/token/${s.address}" rel="noopener">${s.address}</a></p><p>An ERC-20 on Robinhood Chain. Zoxti routes to it; it does not issue it.</p></div>
</section>`;
  const ld = { "@context": "https://schema.org", "@type": "FinancialProduct", name: `${sym} stock token`, description: `${s.name} tokenized stock on Robinhood Chain`, url: `${SITE}/s/${sym}` };
  return layout({
    path: `/s/${sym}`,
    title: `${sym} in sats`,
    page: "stock",
    description: `Buy ${s.name} (${sym}) stock tokens on Robinhood Chain with Bitcoin, USDC or USDT. Live price${m ? `: ${int(m.priceSats)} sats` : ""}.`,
    data: { symbol: sym },
    body: body + `<script type="application/ld+json">${JSON.stringify(ld)}</script>`,
  });
}

async function orderPage(env, id) {
  const order = await withTimeout(getOrder(env, id), 6000);
  if (!order) {
    return layout({
      path: `/order/${id}`,
      title: "Order",
      page: "order",
      description: "Order tracker.",
      data: { orderId: id },
      body: `<section class="wrap page-head"><h1>Order not found</h1><p class="lede">No order with id <code>${esc(shortAddr(id))}</code> on this server. Orders are kept for 30 days.</p></section>`,
    });
  }
  const amount = Number(order.amountIn) / 10 ** order.decimalsIn;
  const body = `
<section class="forest order">
  <div class="wrap">
    <p class="mono">Order ${esc(shortAddr(id))}</p>
    <h1>${num(amount, 8)} ${esc(order.sourceLabel)} → ${esc(order.symbol)}</h1>
    <p class="mono">Expected ${num(Number(order.expectedOut) / 1e18, 4)} · minimum ${num(Number(order.minOut) / 1e18, 4)} · to <a href="/portfolio/${esc(order.recipient)}">${shortAddr(order.recipient)}</a></p>
    <div id="tracker">${stations(order.stations, true)}</div>
    <div id="order-action"></div>
  </div>
</section>
<section class="wrap split">
  <div class="split-text"><h2>If something goes wrong</h2></div>
  <div class="split-fig"><p>If Relay cannot fill the bridge, it refunds the ${esc(order.sourceLabel)} to the address it came from. ${order.vault ? "If the stock price moves past your minimum before settlement, the order vault refunds the ETH to your 0x address." : "If the swap would receive less than your minimum, the transaction reverts and the ETH stays in your wallet."}</p></div>
</section>`;
  return layout({ path: `/order/${id}`, title: `Order ${shortAddr(id)}`, page: "order", description: "Live order tracker.", data: { orderId: id, order }, body });
}

function sellPage() {
  const body = `
<section class="wrap page-head">
  <h1>Sell stock tokens</h1>
  <p class="lede">Sell any of the ten stocks back to ETH in one transaction. Connect the wallet that holds them; only stocks it owns are listed.</p>
</section>
${zstep(44)}
<section class="wrap narrow" id="sell">
  <button class="btn" type="button" id="sell-connect">Connect wallet</button>
  <p class="qmeta">Robinhood Chain (4663). Zoxti asks for an approval of the exact amount, then the sale.</p>
</section>`;
  return layout({ path: "/sell", title: "Sell", page: "sell", description: "Sell NVDA, TSLA, SPY and other stock tokens on Robinhood Chain back to ETH in one click.", body });
}

async function portfolioPage(address) {
  const addr = address || EXAMPLE_HOLDER;
  const body = `
<section class="wrap page-head">
  <h1>Portfolio</h1>
  <form class="addr-form" action="/portfolio" method="get" id="pf-form">
    <label class="vh" for="pf-addr">Address</label>
    <input id="pf-addr" name="address" placeholder="Any 0x address on Robinhood Chain" value="${address ? esc(address) : ""}" spellcheck="false">
    <button class="btn" type="submit">Look up</button>
  </form>
  ${address ? "" : `<p class="qmeta">Example below: a large holder of NVDA stock tokens, <a href="/portfolio/${EXAMPLE_HOLDER}">${shortAddr(EXAMPLE_HOLDER)}</a>.</p>`}
</section>
${zstep(36)}
<section class="wrap" id="pf" data-address="${esc(addr)}"><p class="empty">Reading balances for ${esc(shortAddr(addr))}…</p></section>`;
  return layout({
    path: address ? `/portfolio/${address}` : "/portfolio",
    title: address ? `Portfolio ${shortAddr(address)}` : "Portfolio",
    page: "portfolio",
    description: "Stock-token holdings of any Robinhood Chain address, valued in sats and dollars.",
    data: { address: addr },
    body,
  });
}

async function partnersPage(env) {
  const state = await withTimeout(getRouterState(env), 5000);
  const body = `
<section class="wrap page-head">
  <h1>Partners</h1>
  <p class="lede">Send people to Zoxti with your link. Every order it brings pays you a share of the routing fee in ETH, inside the same transaction as the swap.</p>
</section>
${zstep(56)}
${state ? `<section class="wrap split">
  <div class="split-text"><h2>Terms, read from the contract</h2></div>
  <div class="split-fig"><dl class="facts">
    <div><dt>Routing fee</dt><dd>${(state.feeBps / 100).toFixed(2)}%</dd></div>
    <div><dt>Partner share</dt><dd>${state.partnerShareBps / 100}% of the fee</dd></div>
    ${state.tokenLinked && state.partnerBoostMinBalance !== "0" ? `<div><dt>Partners holding ${int(Number(state.partnerBoostMinBalance) / 1e18)} ${TICKER}</dt><dd>${state.boostedShareBps / 100}% of the fee</dd></div>` : ""}
    <div><dt>Paid to partners so far</dt><dd>${num(state.totalPartnerEthPaid, 5)} ETH</dd></div>
    <div><dt>Contract</dt><dd><a href="${EXPLORER}/address/${state.address}" rel="noopener">${shortAddr(state.address)}</a></dd></div>
  </dl></div>
</section>
<section class="forest"><div class="wrap split"><div class="split-text"><h2>Make your link</h2></div><div class="split-fig">${partnerBuilder()}</div></div></section>` : `<section class="wrap narrow"><p>Partner payouts run inside ZoxtiRouter. This server is not connected to a deployed router, so no partner terms are shown.</p></section>`}`;
  return layout({ path: "/partners", title: "Partners", page: "partners", description: "Earn a share of the routing fee in ETH for every stock-token order your link brings.", data: { routerDeployed: !!state }, body });
}

async function tokenPage(env) {
  const state = await withTimeout(getRouterState(env), 5000);
  const mech = [];
  if (state?.tokenLinked && state.discountMinBalance !== "0") mech.push(`Wallets holding at least ${int(Number(state.discountMinBalance) / 1e18)} ${TICKER} pay no routing fee on buys and sells.`);
  if (state?.tokenLinked && state.partnerBoostMinBalance !== "0") mech.push(`Partners holding at least ${int(Number(state.partnerBoostMinBalance) / 1e18)} ${TICKER} receive ${state.boostedShareBps / 100}% of the routing fee instead of ${state.partnerShareBps / 100}%.`);
  const body = `
<section class="wrap page-head">
  <h1>${TICKER}</h1>
  <p class="lede">The token of the Zoxti router on Robinhood Chain.</p>
  <p class="ca-line"><button class="copy" type="button" data-copy="0xa4b2e06f77f809ebfec0094af14c0a134968538b"><code>0xa4b2e06f77f809ebfec0094af14c0a134968538b</code></button> <a href="${PONS}" rel="noopener">Pons</a> <a href="${EXPLORER}/token/0xa4b2e06f77f809ebfec0094af14c0a134968538b" rel="noopener">Explorer</a> <a href="${X_URL}" rel="noopener">X</a></p>
</section>
${zstep(46)}
${mech.length ? `<section class="wrap split"><div class="split-text"><h2>What it does today</h2></div><div class="split-fig"><ul class="ruled plain">${mech.map((m) => `<li>${m}</li>`).join("")}</ul><p class="fig">Read from ZoxtiRouter at page load.</p></div></section>
<section class="forest"><div class="wrap split"><div class="split-text"><h2>Check a wallet</h2></div><div class="split-fig"><form class="builder" id="holder" autocomplete="off">
  <label for="hc-addr">Robinhood Chain address</label>
  <input id="hc-addr" name="address" placeholder="0x…" spellcheck="false">
  <p class="mono" id="hc-out">The router reads the ${TICKER} balance at the moment of each swap.</p>
</form></div></div></section>${zstep(64)}` : ""}
<section class="wrap split" id="contracts">
  <div class="split-text"><h2>Contracts</h2></div>
  <div class="split-fig"><dl class="facts">
    <div><dt>Token</dt><dd><code>0xa4b2e06f77f809ebfec0094af14c0a134968538b</code></dd></div>
    ${state ? `<div><dt>ZoxtiRouter</dt><dd><a href="${EXPLORER}/address/${state.address}" rel="noopener">${state.address}</a> · <a href="https://repo.sourcify.dev/4663/${state.address}" rel="noopener">Sourcify</a></dd></div>
    <div><dt>Orders settled</dt><dd>${int(state.totalOrdersSettled)}</dd></div>
    <div><dt>ETH routed</dt><dd>${num(state.totalEthRouted, 4)}</dd></div>` : `<div><dt>Swap router in use</dt><dd><a href="${EXPLORER}/address/${FALLBACK_ROUTER}" rel="noopener">${FALLBACK_ROUTER}</a></dd></div>`}
  </dl></div>
</section>`;
  return layout({ path: "/token", title: TICKER, page: "token", description: "Zoxti token contract and the router mechanics it controls on Robinhood Chain.", body });
}

function docsPage() {
  const ex = (s) => `<pre><code>${esc(s)}</code></pre>`;
  const body = `
<section class="wrap page-head"><h1>Docs</h1></section>
${zstep(30)}
<div class="wrap docs">
  <nav class="docs-side" aria-label="Docs"><a href="#orders">How orders settle</a><a href="#assets">Assets and routes</a><a href="#api">API</a><a href="#embed">Partner integration</a><a href="#fees">Fees</a><a href="#regions">Restricted regions</a><a href="#terms">Terms</a></nav>
  <article class="docs-body">
    <h2 id="orders">How orders settle</h2>
    <p>Payments in BTC, USDC on Base or USDT on Arbitrum are bridged to ETH on Robinhood Chain by Relay. The ETH is then swapped into the stock token through the deepest Uniswap v3 route and delivered to the 0x address you enter. Payments in ETH on Robinhood Chain skip the bridge and swap in one transaction.</p>
    <p>Bitcoin payments are a PSBT that you sign in your Bitcoin wallet. Zoxti never holds your keys and never receives your BTC.</p>
    <h2 id="assets">Assets and routes</h2>
    <p>NVDA, TSLA, SPY, AAPL, QQQ, MSFT, AMZN, META, GOOGL and COIN. Each route is WETH → stock or WETH → USDG → stock; the cheaper one is chosen per order. Slippage protection is 1%.</p>
    <h2 id="api">API</h2>
    <p>Base URL <code>https://zoxti.com</code>. JSON, no key, CORS open. Source code for the worker, the site and the router contract is on <a href="${GITHUB}" rel="noopener">GitHub</a>.</p>
    <h3>GET /v1/markets</h3><p>Prices in sats and USD, depth ladder and recent fills.</p>${ex("curl https://zoxti.com/v1/markets")}
    <h3>GET /v1/quote</h3><p><code>symbol</code>, <code>source</code> (BTC, BASE_USDC, ARB_USDT, RH_ETH), <code>amount</code> in the source's smallest unit.</p>${ex("curl 'https://zoxti.com/v1/quote?symbol=NVDA&source=BTC&amount=1000000'")}
    <h3>POST /v1/deposit</h3><p>Creates an order. Returns the steps to sign (PSBT for BTC, transactions for EVM sources) and an <code>orderId</code>.</p>${ex(`curl -X POST https://zoxti.com/v1/deposit -H 'content-type: application/json' \\\n  -d '{"symbol":"NVDA","source":"BTC","amount":"1000000","recipient":"0x…","btcAddress":"bc1q…"}'`)}
    <h3>GET /v1/order/{id}</h3><p>Order status with the three stations and their transactions.</p>
    <h3>GET /v1/sell-quote, GET /v1/sell</h3><p><code>symbol</code>, <code>sharesWei</code>, <code>seller</code>. <code>/v1/sell</code> returns an approval and the sale transaction.</p>
    <h3>GET /v1/portfolio</h3><p><code>address</code>. Stock-token, ETH and USDG balances with values in sats and USD.</p>${ex("curl 'https://zoxti.com/v1/portfolio?address=0xdac1904d823f7d6bcaaf431ceee40c934fed321b'")}
    <h3>GET /v1/swap, GET /v1/partner</h3><p>Direct ETH swap transaction for a recipient; partner earnings and volume.</p>
    <h2 id="embed">Partner integration</h2>
    <p>Add <code>?ref=0xYourAddress</code> to any Zoxti link, or pass <code>referrer</code> to <code>/v1/deposit</code> and <code>/v1/swap</code>. Add <code>&amp;stock=TSLA</code> to preselect a stock.</p>
    <h2 id="fees">Fees</h2>
    <p>Routing fee 0.50% of the ETH swapped, charged by the router. Pool fees (0.01% to 0.30%) and Relay's bridge fee are shown in each quote. Bitcoin network fees are paid by your wallet.</p>
    <p>Wallets holding at least 1,000,000 ${TICKER} pay no routing fee: the router checks the balance of the buyer on buys and of the seller on sells, inside the swap. Partners holding at least 5,000,000 ${TICKER} receive 70% of the fee instead of 50%. Check any wallet on the <a href="/token">token page</a>.</p>
    <h2 id="regions">Restricted regions</h2>
    <p>Ordering is not available from the United States, Canada, the United Kingdom, Switzerland, Russia, Belarus or Ukraine. Requests from these countries receive HTTP 451 on order endpoints. Prices and portfolio lookups stay readable.</p>
    <h2 id="terms">Terms</h2>
    <p>Zoxti is software that prepares transactions for you to sign. It is not a broker-dealer, exchange or issuer, and does not hold funds. Stock tokens are ERC-20 contracts issued by third parties on Robinhood Chain; their terms, redemption and any rights attached are set by their issuers. Prices move, bridges can delay, and on-chain transactions are final.</p>
  </article>
</div>`;
  return layout({ path: "/docs", title: "Docs", page: "docs", description: "How Zoxti orders settle, supported stocks and routes, and the public JSON API.", body });
}

export function renderNotFound() {
  const body = `<section class="wrap nf">
  <h1 class="vh">Page not found</h1>
  ${splitMark(160, "open")}
  <p class="fig">Fig. 0 — nothing settled at this address.</p>
  <a class="link" href="/">Back to the converter</a>
</section>`;
  return html(layout({ path: "/404", title: "Not found", page: "nf", description: "Nothing here.", body }), 404);
}

function ogImage(title, line) {
  return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<style>@font-face{font-family:Geologica;font-weight:400 600;src:url(/assets/fonts/Geologica.woff2) format("woff2")}@font-face{font-family:"Red Hat Mono";src:url(/assets/fonts/RedHatMono.woff2) format("woff2")}</style>
<rect width="1200" height="630" fill="#0F3D2E"/>
<g transform="translate(96 96) scale(2.4)" fill="#E8F1EC"><path d="${LARGE}"/></g>
<text x="96" y="420" font-family="Geologica, Arial, sans-serif" font-size="76" font-weight="600" letter-spacing="-3" fill="#E8F1EC">${esc(title)}</text>
<text x="96" y="500" font-family="Red Hat Mono, monospace" font-size="30" fill="#E8F1EC" opacity=".75">${esc(line)}</text>
<line x1="96" y1="552" x2="700" y2="552" stroke="#E8F1EC" stroke-opacity=".35"/><line x1="700" y1="552" x2="718" y2="576" stroke="#E8F1EC" stroke-opacity=".35"/><line x1="718" y1="576" x2="1104" y2="576" stroke="#E8F1EC" stroke-opacity=".35"/>
</svg>`, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=300" } });
}

async function og(env, path) {
  const sym = path.match(/^\/s\/([A-Z]+)$/)?.[1];
  if (sym && STOCKS[sym]) {
    const overview = await withTimeout(getMarketsOverview(), 5000);
    const m = overview?.stocks.find((x) => x.symbol === sym);
    return ogImage(`${sym} in sats`, m ? `1 ${sym} = ${int(m.priceSats)} sats · ${usd(m.priceUsd)}` : "Robinhood Chain stock token");
  }
  if (path === "" || path === "/") {
    const q = await withTimeout(computeQuote({ symbol: "NVDA", source: "BTC", rawAmount: 1_000_000n, routerAddress: config(env).routerAddress }), 5000);
    return ogImage("Buy stocks with Bitcoin.", q ? `0.01 BTC buys ${num(Number(q.stockOut) / 1e18, 2)} NVDA` : "zoxti.com");
  }
  const titles = { "/markets": "Markets", "/sell": "Sell", "/portfolio": "Portfolio", "/partners": "Partners", "/token": TICKER, "/docs": "Docs" };
  return ogImage(titles[path] || "zoxti", "Tokenized US stocks on Robinhood Chain");
}

function sitemap() {
  const paths = ["/", "/markets", "/sell", "/portfolio", "/partners", "/token", "/docs", ...Object.keys(STOCKS).map((s) => `/s/${s}`)];
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((p) => `<url><loc>${SITE}${p}</loc></url>`).join("")}</urlset>`, { headers: { "content-type": "application/xml" } });
}

export async function renderPage(request, env = {}) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);
  const p = url.pathname.replace(/\/+$/, "") || "/";
  if (p === "/") return html(await homePage(env, url));
  if (p === "/markets") return html(await marketsPage());
  if (p === "/sell") return html(sellPage(), 200, "public, max-age=300");
  if (p === "/portfolio") {
    const q = url.searchParams.get("address");
    if (q && /^0x[0-9a-fA-F]{40}$/.test(q)) return Response.redirect(`${url.origin}/portfolio/${q}`, 302);
    return html(await portfolioPage(null));
  }
  const pf = p.match(/^\/portfolio\/(0x[0-9a-fA-F]{40})$/);
  if (pf) return html(await portfolioPage(pf[1]));
  if (p === "/partners") return html(await partnersPage(env));
  if (p === "/token") return html(await tokenPage(env));
  if (p === "/docs") return html(docsPage(), 200, "public, max-age=300");
  const st = p.match(/^\/s\/([A-Za-z]+)$/);
  if (st) {
    const sym = st[1].toUpperCase();
    if (!STOCKS[sym]) return null;
    if (st[1] !== sym) return Response.redirect(`${url.origin}/s/${sym}`, 301);
    return html(await stockPage(env, sym));
  }
  const od = p.match(/^\/order\/(0x[0-9a-fA-F]{40}|0x[0-9a-fA-F]{64})$/);
  if (od) return html(await orderPage(env, od[1]), 200, "no-store");
  if (p === "/sitemap.xml") return sitemap();
  if (p === "/robots.txt") return new Response(`User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`, { headers: { "content-type": "text/plain" } });
  const ogm = p.match(/^\/og(\/.*)?\.svg$/);
  if (ogm) return og(env, ogm[1] || "/");
  return null;
}