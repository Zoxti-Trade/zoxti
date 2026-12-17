// Checks a Relay API key against /quote (legacy) and /quote/v3. Key comes from RELAY_API_KEY.
const key = process.env.RELAY_API_KEY;
if (!key) throw new Error("Set RELAY_API_KEY");
const body = {
  user: "1PuJjnF476W3zXfVYmJfGnouzFDAXakkL4",
  recipient: "0x1111111111111111111111111111111111111111",
  originChainId: 8253038,
  destinationChainId: 4663,
  originCurrency: "bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8",
  destinationCurrency: "0x0000000000000000000000000000000000000000",
  amount: "1000000",
  tradeType: "EXACT_INPUT",
};
for (const ep of ["/quote", "/quote/v3"]) {
  const res = await fetch("https://api.relay.link" + ep, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key },
    body: JSON.stringify(body),
  });
  const j = await res.json();
  const out = j.details?.currencyOut ?? j.fees ? JSON.stringify(j.details?.currencyOut?.amountFormatted ?? Object.keys(j)) : "";
  console.log(ep, res.status, j.errorCode || j.message || "", out, "keys:", Object.keys(j).join(","));
}
