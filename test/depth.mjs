import { bestRoute, buildSwap } from "../worker/src/markets.js";

const RPC = "https://rpc.mainnet.chain.robinhood.com";
const from = "0x1111111111111111111111111111111111111111";

async function simulate(tx, value) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "eth_call",
      params: [{ from, to: tx.to, data: tx.data, value: "0x" + value.toString(16) }, "latest", { [from]: { balance: "0x" + (10n ** 20n).toString(16) } }],
    }),
  });
  const body = await res.json();
  return !body.error;
}

// Largest fraction of the local quote that the real swap still delivers (binary search on minOut).
async function realFraction(sym, eth) {
  const r = await bestRoute(sym, eth);
  let lo = 0.5, hi = 1.05;
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2;
    const minOut = (r.amountOut * BigInt(Math.round(mid * 1e6))) / 1_000_000n;
    const tx = buildSwap({ hops: r.hops, minOut, value: eth, stock: r.market.address });
    if (await simulate(tx, eth)) lo = mid; else hi = mid;
  }
  return lo;
}

for (const sym of ["NVDA", "TSLA", "SPY", "AAPL", "MSFT", "COIN"]) {
  const row = [];
  for (const eth of [10n ** 17n, 10n ** 18n, 3n * 10n ** 18n]) {
    const f = await realFraction(sym, eth);
    row.push(`${Number(eth) / 1e18} ETH: real/local ${(f * 100).toFixed(2)}%`);
  }
  console.log(sym.padEnd(5), row.join("  |  "));
}
