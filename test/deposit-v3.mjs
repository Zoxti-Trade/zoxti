// Creates quote-only orders (no funds move) through handleRequest with RELAY_API_KEY set,
// to check that /quote/v3 steps still produce a PSBT for BTC and transactions for EVM sources.
import { handleRequest } from "../worker/src/index.js";

const env = { RELAY_API_KEY: process.env.RELAY_API_KEY };
const assets = async () => new Response("", { status: 404 });
const recipient = "0x4838b106fce9647bdf1e7877bf73ce8b0bad5f97";
const cases = [
  { symbol: "NVDA", source: "BTC", amount: "1000000", btcAddress: "1PuJjnF476W3zXfVYmJfGnouzFDAXakkL4" },
  { symbol: "TSLA", source: "BASE_USDC", amount: "50000000", evmSender: "0xF977814e90dA44bFA03b6295A0616a897441aceC" },
];
for (const c of cases) {
  const res = await handleRequest(new Request("http://x/v1/deposit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...c, recipient }) }), env, assets);
  const j = await res.json();
  if (j.error) { console.log(c.source, res.status, "error:", j.error); continue; }
  console.log(c.source, res.status, "orderId", String(j.orderId).slice(0, 18) + "…", "steps", (j.steps || []).map((s) => s.id).join(","), "psbt", j.psbt ? j.psbt.length : null, "txs", (j.steps || []).filter((s) => s.data?.to || s.items?.[0]?.data?.to).length);
  const o = await handleRequest(new Request(`http://x/v1/order/${j.orderId}`), env, assets);
  const oj = await o.json();
  console.log("   order", o.status, oj.relayStatus, (oj.stations || oj.steps || []).map((s) => `${s.id}:${s.done}`).join(" "));
}
