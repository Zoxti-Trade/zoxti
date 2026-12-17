const base = process.argv[2] || "https://zoxti.com";
const paths = [
  "/v1/markets",
  "/v1/quote?symbol=NVDA&source=BTC&amount=1000000",
  "/v1/quote?symbol=TSLA&source=BASE_USDC&amount=250000000",
  "/v1/quote?symbol=SPY&source=RH_ETH&amount=100000000000000000",
  "/v1/sell-quote?symbol=NVDA&sharesWei=1000000000000000000",
  "/",
  "/s/NVDA",
  "/markets",
];

for (const p of paths) {
  const t = Date.now();
  const res = await fetch(base + p);
  const text = await res.text();
  let note = "";
  if (p.startsWith("/v1/")) {
    try {
      const j = JSON.parse(text);
      if (j.error) note = "error: " + j.error;
      else if (j.stocks) note = `stocks ${j.stocks.length}, swaps ${j.recentSwaps?.length ?? 0}, BTC $${j.btcPriceUsd}, ETH $${j.ethPriceUsd}`;
      else if (j.impliedShareUsd) note = `share $${j.impliedShareUsd}, ${j.spotEstimate ? "spot estimate" : "Relay quote"}`;
      else if (Array.isArray(j.items)) note = `${j.items.length} swaps`;
      else if (Array.isArray(j)) note = `${j.length} items`;
      else note = text.slice(0, 140);
    } catch {
      note = text.slice(0, 140);
    }
  } else {
    note = `${text.length}b${/RPC failed|unavailable/i.test(text) ? " (has RPC error text)" : ""}`;
  }
  console.log(String(res.status).padEnd(4), String(Date.now() - t).padStart(5) + "ms", p, "-", note);
}
