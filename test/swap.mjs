import { bestRoute, bestSellRoute, buildSwap, quoteHop, STOCKS } from "../worker/src/markets.js";

for (const sym of Object.keys(STOCKS)) {
  const buy = await bestRoute(sym, 50_000_000_000_000_000n);
  const sell = await bestSellRoute(sym, buy.amountOut);
  const buyUnits = Number(buy.amountOut) / 1e18;
  const sellEth = Number(sell.amountOut) / 1e18;
  console.log(
    `${sym.padEnd(5)} buy 0.05 ETH -> ${buyUnits.toFixed(4).padStart(8)} ${sym.padEnd(5)} (${buy.hops.map((h) => h.fee).join("+")}) | sell back -> ${sellEth.toFixed(4)} ETH`
  );
  if (buyUnits <= 0 || sellEth <= 0.04) {
    throw new Error(`${sym} roundtrip quote out of bounds: buy=${buyUnits}, sellEth=${sellEth}`);
  }
}

const from = "0x1111111111111111111111111111111111111111";
for (const sym of ["NVDA", "TSLA", "SPY", "AAPL", "QQQ"]) {
  const r = await bestRoute(sym, 50_000_000_000_000_000n);
  const tx = buildSwap({ hops: r.hops, minOut: r.minOut, value: 50_000_000_000_000_000n, stock: r.market.address });
  const res = await fetch("https://rpc.mainnet.chain.robinhood.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [{
        from,
        to: tx.to,
        data: tx.data,
        value: "0x" + (50_000_000_000_000_000n).toString(16),
      }, "latest", { [from]: { balance: "0x" + (10n ** 18n).toString(16) } }],
    }),
  });
  const body = await res.json();
  if (body.error) throw new Error(sym + " reverted: " + (body.error.data || body.error.message));
  console.log("[OK] Onchain swap simulation passed:", sym);
}

const sample = quoteHop(2n ** 96n, 10n ** 24n, 0n, 500, true);
if (sample !== 0n) throw new Error("zero input should quote zero");
