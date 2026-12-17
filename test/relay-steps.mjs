// Prints the step shape of /quote vs /quote/v3 for a BTC and a Base USDC order. Key comes from RELAY_API_KEY.
const key = process.env.RELAY_API_KEY;
const cases = {
  BTC: { user: "1PuJjnF476W3zXfVYmJfGnouzFDAXakkL4", originChainId: 8253038, originCurrency: "bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8", amount: "1000000" },
  USDC: { user: "0xF977814e90dA44bFA03b6295A0616a897441aceC", originChainId: 8453, originCurrency: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "50000000" },
};
const trim = (v) => (typeof v === "string" && v.length > 80 ? v.slice(0, 40) + `…(${v.length})` : v);
const shrink = (o) => JSON.parse(JSON.stringify(o, (k, v) => trim(v)));
for (const [name, c] of Object.entries(cases)) {
  for (const ep of ["/quote", "/quote/v3"]) {
    const res = await fetch("https://api.relay.link" + ep, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key },
      body: JSON.stringify({ ...c, recipient: "0x1111111111111111111111111111111111111111", destinationChainId: 4663, destinationCurrency: "0x0000000000000000000000000000000000000000", tradeType: "EXACT_INPUT" }),
    });
    const j = await res.json();
    console.log(`\n=== ${name} ${ep} ${res.status} requestId=${j.requestId}`);
    console.log(JSON.stringify(shrink(j.steps), null, 1).slice(0, 1800));
    console.log("details.timeEstimate:", j.details?.timeEstimate, "currencyIn.amountUsd:", j.details?.currencyIn?.amountUsd);
  }
}
