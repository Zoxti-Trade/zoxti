# zoxti

Buy US stock tokens on Robinhood Chain with Bitcoin, USDC or USDT.

Live at [zoxti.com](https://zoxti.com) · [@usezoxti](https://x.com/usezoxti) · $ZXTI [`0xa4b2e06f77f809ebfec0094af14c0a134968538b`](https://robinhoodchain.blockscout.com/token/0xa4b2e06f77f809ebfec0094af14c0a134968538b)

Zoxti is non-custodial routing software. It quotes ten stock tokens straight from their Uniswap v3 pools on Robinhood Chain (chain 4663), prices them in sats, and routes a payment from another chain into the stock token in the buyer's own wallet. It is not a broker-dealer or an issuer, and it is not offered to persons in the United States, Canada, the United Kingdom, Switzerland, Russia, Belarus or Ukraine.

## How a purchase works

1. **Quote.** The worker reads `slot0` and `liquidity` of each stock pool in one batched RPC call and quotes the swap locally (1 hop through WETH, or 2 hops through USDG). The price impact model is checked against `eth_call` swap simulations in `test/depth.mjs`.
2. **Pay.** BTC, Base USDC and Arbitrum USDT are bridged to ETH on Robinhood Chain by [Relay](https://relay.link). BTC is paid by signing a PSBT in the buyer's wallet. ETH already on Robinhood Chain skips this step.
3. **Swap.** The ETH is swapped into the stock token and sent to the buyer's address. Every order has a tracker page at `/order/<id>`.

## Router contract

`contracts/ZoxtiRouter.sol` is deployed on Robinhood Chain at [`0xaaada4d235383d1a14ffa0fa47d81cdd1747b7c9`](https://robinhoodchain.blockscout.com/address/0xaaada4d235383d1a14ffa0fa47d81cdd1747b7c9) and verified on Sourcify ([exact match](https://repo.sourcify.dev/4663/0xaaada4d235383d1a14ffa0fa47d81cdd1747b7c9)). Every buy and sell on zoxti.com goes through it.

What the contract does:

- `predictOrderAddress` gives each bridged order a CREATE2 deposit address. The buyer, stock, minimum output and referrer are hashed into the address, so nobody can change them later.
- `settleOrder` can be called by anyone. It sweeps the ETH at the order address, takes the fee and swaps into the stock for the buyer.
- `refundOrder` can be called by anyone. It sends 100% of the ETH at the order address back to the buyer, with no fee.
- `buyStock`, `sellStockForEth` and `sellStockForUsdg` are direct one-transaction swaps.
- The fee is 0.50% by default and is capped at 2% in `setConfig`. A referrer gets 50% of the fee, or 70% when they hold `partnerBoostMinBalance` of the project token. Buyers holding `discountMinBalance` pay no fee.

Bridged payments currently land in the buyer's own wallet, and the tracker prepares a single `buyStock` transaction. Order addresses (`ORDER_VAULTS = "1"` in `wrangler.toml`) stay off until a keeper that calls `settleOrder` is running.

`npm run test:router-live` checks the deployed router's config and simulates `buyStock` with a referrer for all ten stocks.

## API

All endpoints are `GET` unless noted and return JSON.

| Endpoint | What it returns |
| --- | --- |
| `/v1/markets` | All ten stocks: price in USD and sats, pool, impact at 0.01 / 0.1 / 1 ETH, recent swaps |
| `/v1/quote?symbol=NVDA&source=BTC&amount=1000000` | Shares out, implied share price, route and minimum output |
| `/v1/sell-quote?symbol=NVDA&sharesWei=1000000000000000000` | ETH out for selling a stock token |
| `/v1/portfolio?address=0x...` | Stock token balances and their value |
| `POST /v1/deposit` | Creates an order and returns the payment step (PSBT for BTC, transactions for EVM) |
| `/v1/order/<id>` | Order status: sent, landed on Robinhood Chain, delivered |

`source` is one of `BTC`, `BASE_USDC`, `ARB_USDT`, `RH_ETH`. `amount` is in the source's smallest unit (sats, 6-decimal USDC/USDT, wei).

```sh
curl "https://zoxti.com/v1/quote?symbol=TSLA&source=BASE_USDC&amount=250000000"
```

## Run it

```sh
npm install
npm run dev          # http://127.0.0.1:8787
npm test             # router simulation (eth_call state override) + swap simulations
npm run test:routes  # every page and API route against the local server
```

Deploy with Wrangler from `worker/`. Optional secrets:

- `RELAY_API_KEY`: Relay throttles quotes sent without a key.
- `RH_RPC_URL`: a keyed Robinhood Chain RPC. The official public RPC rate-limits Cloudflare Worker IPs, so the worker falls back across several public providers.

## Layout

```
contracts/   ZoxtiRouter.sol and its build output
worker/src/  Cloudflare Worker: API (index.js), pool math (markets.js), server-rendered pages (pages.js)
site/        static assets: CSS, client script, fonts, Open Graph images
test/        router, swap, depth and route checks
scripts/     font download and Open Graph image rendering
```

## License

MIT
