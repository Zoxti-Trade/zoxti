import { encodeFunctionData, decodeFunctionResult, parseAbi } from "viem";
import { bestRoute, buildSwap } from "../worker/src/markets.js";

const ROUTER = process.env.ZOXTI_ROUTER || "0xaaada4d235383d1a14ffa0fa47d81cdd1747b7c9";
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const abi = parseAbi([
  "function owner() view returns (address)",
  "function feeCollector() view returns (address)",
  "function feeBps() view returns (uint16)",
  "function partnerShareBps() view returns (uint16)",
  "function projectToken() view returns (address)",
]);

async function call(params, overrides) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: overrides ? [params, "latest", overrides] : [params, "latest"] }),
  });
  return res.json();
}

for (const fn of ["owner", "feeCollector", "feeBps", "partnerShareBps", "projectToken"]) {
  const r = await call({ to: ROUTER, data: encodeFunctionData({ abi, functionName: fn }) });
  if (r.error) throw new Error(`${fn}: ${r.error.message}`);
  console.log(`${fn.padEnd(16)} ${decodeFunctionResult({ abi, functionName: fn, data: r.result })}`);
}

const from = "0x1111111111111111111111111111111111111111";
const referrer = "0x2222222222222222222222222222222222222222";
const value = 50_000_000_000_000_000n;
for (const sym of ["NVDA", "TSLA", "SPY", "AAPL", "QQQ", "MSFT", "AMZN", "META", "GOOGL", "COIN"]) {
  const r = await bestRoute(sym, value);
  const tx = buildSwap({ hops: r.hops, minOut: r.minOut, value, stock: r.market.address, referrer, recipient: from, routerAddress: ROUTER });
  if (tx.mode !== "zoxti-router") throw new Error("not routed through ZoxtiRouter");
  const body = await call({ from, to: tx.to, data: tx.data, value: "0x" + value.toString(16) }, { [from]: { balance: "0x" + (10n ** 18n).toString(16) } });
  if (body.error) throw new Error(`${sym} buyStock reverted: ${body.error.data || body.error.message}`);
  console.log(`[OK] buyStock via ZoxtiRouter with referrer: ${sym} (${r.hops.length} hop)`);
}
