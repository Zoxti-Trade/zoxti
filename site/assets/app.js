(() => {
  const Z = window.ZOXTI || {};
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const num = (n, d = 4) => (Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: d });
  const int = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
  const usd = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
  const isEvm = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
  const fee = (f) => f / 10000 + "%";
  const SOURCES = {
    BTC: { dec: 8, word: "BTC", kind: "btc" },
    BASE_USDC: { dec: 6, word: "USDC", kind: "evm", chainId: 8453, chainName: "Base" },
    ARB_USDT: { dec: 6, word: "USDT", kind: "evm", chainId: 42161, chainName: "Arbitrum" },
    RH_ETH: { dec: 18, word: "ETH", kind: "rh", chainId: 4663, chainName: "Robinhood Chain" },
  };
  const DEFAULTS = { BTC: "0.01", BASE_USDC: "250", ARB_USDT: "250", RH_ETH: "0.1" };
  const EXPLORER = Z.explorer || "https://robinhoodchain.blockscout.com";
  const SVG_HALVES = ["M6.566 14.2 A20 20 0 0 1 43.015 30.2 L21.6 30.2 L33.6 14.2 Z", "M41.434 33.8 A20 20 0 0 1 4.985 17.8 L26.4 17.8 L14.4 33.8 Z"];
  const splitMark = (size) => `<svg class="mark split" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true"><path class="a" fill="currentColor" d="${SVG_HALVES[0]}"/><path class="b" fill="currentColor" d="${SVG_HALVES[1]}"/></svg>`;

  async function api(path, opts) {
    const res = await fetch(path, opts);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { status: res.status });
    return body;
  }

  function toRaw(human, dec) {
    const clean = String(human).replace(/[, _]/g, "");
    if (!/^\d*\.?\d*$/.test(clean) || !/\d/.test(clean)) return null;
    const [w, f = ""] = clean.split(".");
    const raw = BigInt(w || "0") * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || "0");
    return raw > 0n ? raw : null;
  }

  // ---------- referral ----------
  const params = new URLSearchParams(location.search);
  if (isEvm(params.get("ref"))) localStorage.setItem("zoxti.ref", params.get("ref"));
  const referrer = () => localStorage.getItem("zoxti.ref") || undefined;

  // ---------- chrome ----------
  const menu = $(".nav-menu");
  if (menu) menu.addEventListener("click", () => {
    const sheet = $("#sheet");
    const open = sheet.hidden;
    sheet.hidden = !open;
    menu.setAttribute("aria-expanded", String(open));
    menu.textContent = open ? "Close" : "Menu";
  });
  document.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-copy]");
    if (!btn) return;
    const value = btn.dataset.copy;
    if (!value || value.includes("{")) return;
    await navigator.clipboard.writeText(value).catch(() => {});
    btn.classList.add("done");
    setTimeout(() => btn.classList.remove("done"), 1200);
  });

  // ---------- wallet ----------
  const CHAINS = {
    4663: { chainId: "0x1237", chainName: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://rpc.mainnet.chain.robinhood.com"], blockExplorerUrls: [EXPLORER] },
    8453: { chainId: "0x2105" },
    42161: { chainId: "0xa4b1" },
  };

  async function connect(chainId) {
    const eth = window.ethereum;
    if (!eth) throw new Error("No browser wallet found. Install MetaMask, Rabby or another EVM wallet.");
    const [account] = await eth.request({ method: "eth_requestAccounts" });
    if (chainId) {
      const hex = "0x" + chainId.toString(16);
      const current = await eth.request({ method: "eth_chainId" });
      if (current.toLowerCase() !== hex) {
        try {
          await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
        } catch (err) {
          if (err.code === 4902 && CHAINS[chainId]?.chainName) {
            await eth.request({ method: "wallet_addEthereumChain", params: [CHAINS[chainId]] });
          } else throw err;
        }
      }
    }
    return account;
  }

  async function sendTx(from, tx) {
    const hash = await window.ethereum.request({
      method: "eth_sendTransaction",
      params: [{ from, to: tx.to, data: tx.data, value: "0x" + BigInt(tx.value || 0).toString(16) }],
    });
    return hash;
  }

  async function waitReceipt(hash) {
    for (let i = 0; i < 120; i++) {
      const r = await window.ethereum.request({ method: "eth_getTransactionReceipt", params: [hash] });
      if (r) {
        if (r.status !== "0x1") throw new Error("Transaction reverted: " + hash);
        return r;
      }
      await new Promise((ok) => setTimeout(ok, 1500));
    }
    throw new Error("Timed out waiting for " + hash);
  }

  // ---------- converter ----------
  const form = $("#converter");
  if (form) {
    const amount = $("#cv-amount");
    const source = $("#cv-source");
    const symbol = $("#cv-symbol");
    const out = $("#cv-out");
    const meta = $("#cv-meta");
    const h1 = $(".hero h1");
    let seq = 0;
    let lastQuote = null;
    let timer;

    const NAMES = { NVDA: "NVIDIA", TSLA: "Tesla", SPY: "the S&P 500", AAPL: "Apple", QQQ: "the Nasdaq 100", MSFT: "Microsoft", AMZN: "Amazon", META: "Meta", GOOGL: "Google", COIN: "Coinbase" };
    const WORDS = { BTC: "Bitcoin", BASE_USDC: "USDC", ARB_USDT: "USDT", RH_ETH: "ETH" };

    function renderMeta(q) {
      const route = [q.source === "RH_ETH" ? "ETH" : "Relay → ETH", ...q.hops.map((h) => fee(h.fee) + " pool")].join(" → ");
      meta.className = "qmeta";
      meta.innerHTML = `<span>${esc(route)} → ${esc(q.symbol)}</span><span>1 ${esc(q.symbol)} = ${int(q.impliedShareSats)} sats (${usd(q.impliedShareUsd)})</span><span>fee 0.50% · 0% with ZXTI</span><span>min ${num(Number(q.minOut) / 1e18, 4)}</span>${q.spotEstimate ? "<span>estimate · exact quote at payment</span>" : ""}<span data-age="${q.quotedAt}"></span>`;
      tickAge();
    }

    function tickAge() {
      const el = $("[data-age]", meta);
      if (!el) return;
      const s = Math.max(0, Math.round((Date.now() - Number(el.dataset.age)) / 1000));
      el.textContent = `quoted ${s}s ago`;
      out.classList.toggle("stale", s > 30);
    }
    setInterval(tickAge, 1000);
    tickAge();

    async function requote() {
      const src = SOURCES[source.value];
      const raw = toRaw(amount.value, src.dec);
      if (h1) h1.textContent = `Buy ${NAMES[symbol.value] || symbol.value} with ${WORDS[source.value]}.`;
      if (!raw) {
        out.textContent = "…";
        meta.className = "qmeta err";
        meta.textContent = "Enter an amount.";
        return;
      }
      const id = ++seq;
      out.classList.add("stale");
      try {
        const q = await api(`/v1/quote?symbol=${symbol.value}&source=${source.value}&amount=${raw}`);
        if (id !== seq) return;
        lastQuote = q;
        const n = Number(q.stockOut) / 1e18;
        out.textContent = num(n, n >= 1 ? 2 : 4);
        out.classList.remove("stale", "fresh");
        void out.offsetWidth;
        out.classList.add("fresh");
        renderMeta(q);
        if (q.restricted) $("#cv-geo").textContent = "Ordering is not available from your country. Prices stay readable.";
      } catch (err) {
        if (id !== seq) return;
        out.textContent = "…";
        meta.className = "qmeta err";
        meta.textContent = err.message;
      }
    }

    const schedule = () => { clearTimeout(timer); timer = setTimeout(requote, 350); };
    amount.addEventListener("input", schedule);
    source.addEventListener("change", () => { amount.value = DEFAULTS[source.value]; requote(); closeCheckout(); });
    symbol.addEventListener("change", () => { requote(); closeCheckout(); });
    form.addEventListener("submit", (e) => { e.preventDefault(); requote(); });
    setInterval(() => { if (document.visibilityState === "visible") requote(); }, 20000);
    if (Z.page === "home" || out.textContent.trim() === "…") requote();

    $$("[data-pick]").forEach((cell) => cell.addEventListener("click", (e) => {
      if (Z.page !== "home" || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      symbol.value = cell.dataset.pick;
      requote();
      closeCheckout();
      window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }));

    // ---------- checkout ----------
    const box = $("#checkout");
    const go = $("#cv-go");
    function closeCheckout() { box.hidden = true; box.innerHTML = ""; }

    go.addEventListener("click", () => {
      const src = SOURCES[source.value];
      const raw = toRaw(amount.value, src.dec);
      if (!raw) return amount.focus();
      box.hidden = false;
      const savedTo = localStorage.getItem("zoxti.recipient") || "";
      const savedBtc = localStorage.getItem("zoxti.btc") || "";
      const head = `<h2>${esc(amount.value)} ${src.word} → ${esc(symbol.value)}</h2>`;
      if (src.kind === "btc") {
        box.innerHTML = `${head}<div class="form-grid">
  <label>Send the stocks to (your Robinhood Chain 0x address)<input class="text" id="co-to" value="${esc(savedTo)}" placeholder="0x…" spellcheck="false"></label>
  <label>Pay from (the Bitcoin address in your wallet)<input class="text" id="co-btc" value="${esc(savedBtc)}" placeholder="bc1q…" spellcheck="false"></label>
  <div class="actions"><button class="btn" type="button" id="co-create">Create order</button></div>
  <p class="note">You will sign one Bitcoin transaction in your wallet. Zoxti never receives your BTC or your keys.</p>
  <p class="err-text" id="co-err" role="alert"></p>
</div>`;
      } else if (src.kind === "evm") {
        box.innerHTML = `${head}<div class="form-grid">
  <label>Send the stocks to (Robinhood Chain 0x address, defaults to the connected wallet)<input class="text" id="co-to" value="${esc(savedTo)}" placeholder="0x…" spellcheck="false"></label>
  <div class="actions"><button class="btn" type="button" id="co-create">Connect wallet and pay on ${src.chainName}</button></div>
  <p class="note">Your wallet asks for ${src.word} on ${src.chainName}: usually an approval, then the payment.</p>
  <p class="err-text" id="co-err" role="alert"></p>
</div>`;
      } else {
        box.innerHTML = `${head}<div class="form-grid">
  <div class="actions"><button class="btn" type="button" id="co-create">Connect wallet and buy</button></div>
  <p class="note">One transaction on Robinhood Chain. The stocks go to the same wallet.</p>
  <p class="err-text" id="co-err" role="alert"></p>
</div>`;
      }
      $("#co-create").addEventListener("click", () => createOrder(src, raw));
      box.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });

    async function createOrder(src, raw) {
      const err = $("#co-err");
      const btn = $("#co-create");
      err.textContent = "";
      btn.disabled = true;
      try {
        let recipient = $("#co-to")?.value.trim();
        let account;
        if (src.kind !== "btc") {
          account = await connect(src.chainId);
          if (!recipient) recipient = account;
        }
        if (!isEvm(recipient)) throw new Error("Enter the 0x address that should receive the stocks.");
        localStorage.setItem("zoxti.recipient", recipient);
        const body = { symbol: symbol.value, source: source.value, amount: raw.toString(), recipient, referrer: referrer() };
        if (src.kind === "btc") {
          body.btcAddress = $("#co-btc").value.trim();
          if (!body.btcAddress) throw new Error("Enter the Bitcoin address you will pay from.");
          localStorage.setItem("zoxti.btc", body.btcAddress);
        }
        if (src.kind === "evm") body.evmSender = account;
        btn.textContent = "Preparing…";
        const order = await api("/v1/deposit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

        if (src.kind === "rh") {
          btn.textContent = "Confirm in wallet…";
          const hash = await sendTx(account, order.tx);
          paid(`<p>Swap sent. <a href="${EXPLORER}/tx/${hash}" rel="noopener">${short(hash)}</a></p><p class="actions"><a class="btn btn-line" href="/portfolio/${recipient}">See portfolio</a></p>`);
          return;
        }
        if (src.kind === "evm") {
          const items = (order.steps || []).flatMap((s) => s.items.map((it) => it.data)).filter((d) => d && d.to);
          if (!items.length) throw new Error("Relay returned no transaction to sign.");
          for (let i = 0; i < items.length; i++) {
            btn.textContent = `Confirm ${i + 1} of ${items.length} in wallet…`;
            const hash = await sendTx(account, items[i]);
            btn.textContent = "Waiting for confirmation…";
            await waitReceipt(hash);
          }
          paid(trackLink(order));
          return;
        }
        paid(btcPay(order));
      } catch (e) {
        err.textContent = e.message || String(e);
        btn.disabled = false;
        btn.textContent = src.kind === "btc" ? "Create order" : src.kind === "evm" ? `Connect wallet and pay on ${src.chainName}` : "Connect wallet and buy";
      }
    }

    function trackLink(order) {
      return order.orderId
        ? `<p>Payment sent. The tracker follows the bridge and the swap.</p><p class="actions"><a class="btn" href="/order/${order.orderId}">Track this order</a></p>`
        : `<p>Payment sent.</p>`;
    }

    function btcPay(order) {
      if (!order.psbt) return `<p class="err-text">Relay did not return a Bitcoin transaction. Try again in a minute.</p>`;
      const hasUnisat = !!window.unisat;
      setTimeout(() => {
        $("#co-unisat")?.addEventListener("click", async () => {
          const e = $("#co-pay-err");
          try {
            const hex = /^[0-9a-f]+$/i.test(order.psbt) ? order.psbt : [...atob(order.psbt)].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
            const signed = await window.unisat.signPsbt(hex);
            const txid = await window.unisat.pushPsbt(signed);
            e.textContent = "";
            $("#co-pay-state").innerHTML = `Broadcast: <a href="https://mempool.space/tx/${txid}" rel="noopener">${short(txid)}</a>`;
          } catch (err) {
            e.textContent = err.message || String(err);
          }
        });
      });
      return `<p>Sign this Bitcoin transaction in your wallet. It pays ${esc(amount.value)} BTC into Relay's bridge for your order.</p>
<p class="actions">${hasUnisat ? `<button class="btn" type="button" id="co-unisat">Sign with UniSat</button>` : ""}<button class="btn btn-line" type="button" data-copy="${esc(order.psbt)}">Copy PSBT</button>${order.orderId ? `<a class="btn btn-line" href="/order/${order.orderId}">Track this order</a>` : ""}</p>
<textarea class="psbt" readonly aria-label="PSBT">${esc(order.psbt)}</textarea>
<p class="note" id="co-pay-state">Any wallet that signs PSBTs works: Xverse, Sparrow, Leather. Sign and broadcast from it.</p>
<p class="err-text" id="co-pay-err" role="alert"></p>`;
    }

    function paid(inner) {
      box.innerHTML = `<div class="pay-box">${splitMark(72)}<div>${inner}</div></div>`;
      requestAnimationFrame(() => requestAnimationFrame(() => $(".mark.split", box)?.classList.add("open")));
    }
  }

  // ---------- partner builder ----------
  const builder = $("#builder");
  if (builder) {
    const input = $("#pb-addr");
    const link = $("#pb-link");
    const copy = $("#pb-copy");
    const stats = $("#pb-stats");
    input.addEventListener("input", async () => {
      const a = input.value.trim();
      const ok = isEvm(a);
      copy.disabled = !ok;
      link.textContent = `zoxti.com/?ref=${ok ? a : "0x…"}`;
      copy.dataset.copy = ok ? `https://zoxti.com/?ref=${a}` : "";
      stats.textContent = "";
      if (!ok) return;
      try {
        const p = await api(`/v1/partner?address=${a}`);
        const earned = Number(p.earnedWei) / 1e18;
        const vol = Number(p.volumeWei) / 1e18;
        stats.textContent = earned || vol ? `Earned ${num(earned, 6)} ETH on ${num(vol, 4)} ETH of orders.` : "No orders through this link yet.";
      } catch {}
    });
  }

  // ---------- holder check ----------
  const holder = $("#holder");
  if (holder) {
    const input = $("#hc-addr");
    const out = $("#hc-out");
    holder.addEventListener("submit", (e) => e.preventDefault());
    input.addEventListener("input", async () => {
      const a = input.value.trim();
      if (!isEvm(a)) return;
      out.textContent = "Reading the router…";
      try {
        const h = await api(`/v1/holder?address=${a}`);
        if (input.value.trim() !== a) return;
        if (!h.tokenLinked) { out.textContent = "The router has no token linked."; return; }
        const bal = Number(h.balanceWei) / 1e18;
        const need = Number(h.discountMinBalanceWei) / 1e18;
        const boostNeed = Number(h.partnerBoostMinBalanceWei) / 1e18;
        const lines = [`Holds ${int(bal)} ZXTI.`];
        lines.push(h.feeBps === 0 ? "Routing fee: 0% on buys and sells." : `Routing fee: ${(h.feeBps / 100).toFixed(2)}%. ${int(need - bal)} more ZXTI for 0%.`);
        if (boostNeed) lines.push(bal >= boostNeed ? `Partner share: ${h.partnerShareBps / 100}% of the fee.` : `Partner share: ${h.partnerShareBps / 100}% of the fee. ${int(boostNeed - bal)} more ZXTI for ${h.boostedShareBps / 100}%.`);
        out.textContent = lines.join(" ");
      } catch (e) {
        out.textContent = e.message || "Could not read the router.";
      }
    });
  }

  // ---------- portfolio ----------
  const pf = $("#pf");
  if (pf) {
    const address = pf.dataset.address;
    api(`/v1/portfolio?address=${address}`).then((p) => {
      const held = p.holdings.filter((h) => h.balanceWei !== "0").sort((a, b) => b.valueUsd - a.valueUsd);
      const stockUsd = held.reduce((s, h) => s + h.valueUsd, 0) || 1;
      pf.innerHTML = `<div class="total"><span class="big">${int(p.totalSats)} sats</span><span>${usd(p.totalUsd)}</span><span>${num(p.ethBalance, 5)} ETH · ${num(p.usdgBalance, 2)} USDG</span><a href="${EXPLORER}/address/${address}" rel="noopener">${short(address)}</a></div>
${held.length ? `<ol class="ruled holdings">${held.map((h) => `<li><a class="tk" href="/s/${h.symbol}">${h.symbol}</a><span class="n">${num(h.shares, 4)}</span><span class="n">${int(h.valueSats)} sats</span><span class="n">${usd(h.valueUsd)}</span><span class="bar" title="${num((h.valueUsd / stockUsd) * 100, 1)}% of stock value"><i style="width:${((h.valueUsd / stockUsd) * 100).toFixed(1)}%"></i></span></li>`).join("")}</ol>
<p class="fig">Fig. 1 — Balances read from Robinhood Chain, valued at pool prices. Bars show each stock's share of the stock value.</p>` : `<p class="empty">This address holds none of the ten stock tokens.</p>`}`;
    }).catch((e) => { pf.innerHTML = `<p class="err-text">${esc(e.message)}</p>`; });
  }

  // ---------- sell ----------
  const sell = $("#sell");
  if (sell) {
    $("#sell-connect").addEventListener("click", async () => {
      try {
        const account = await connect(4663);
        const p = await api(`/v1/portfolio?address=${account}`);
        const held = p.holdings.filter((h) => h.balanceWei !== "0");
        if (!held.length) {
          sell.innerHTML = `<p class="note">${short(account)} holds none of the ten stock tokens.</p>`;
          return;
        }
        sell.innerHTML = `<p class="mono">${short(account)}</p><div class="form-grid">
  <label>Stock<select class="text" id="sl-sym">${held.map((h) => `<option value="${h.symbol}" data-wei="${h.balanceWei}">${h.symbol} — ${num(h.shares, 6)} held</option>`).join("")}</select></label>
  <label>Amount<input class="text" id="sl-amt" inputmode="decimal" spellcheck="false"></label>
  <p class="qmeta" id="sl-q"></p>
  <div class="actions"><button class="btn btn-line" type="button" id="sl-max">All</button><button class="btn" type="button" id="sl-go" disabled>Sell</button></div>
  <p class="err-text" id="sl-err" role="alert"></p>
</div>`;
        const sym = $("#sl-sym"), amt = $("#sl-amt"), q = $("#sl-q"), goBtn = $("#sl-go"), err = $("#sl-err");
        let t, seqS = 0;
        const quote = async () => {
          const wei = toRaw(amt.value, 18);
          goBtn.disabled = true;
          if (!wei) { q.textContent = ""; return; }
          const id = ++seqS;
          try {
            const r = await api(`/v1/sell-quote?symbol=${sym.value}&sharesWei=${wei}`);
            if (id !== seqS) return;
            q.innerHTML = `<span>receive ${num(Number(r.ethOut) / 1e18, 6)} ETH</span><span>${int(r.satsOut)} sats · ${usd(r.usdOut)}</span><span>min ${num(Number(r.minEthOut) / 1e18, 6)} ETH</span><span>fee 0.50% · 0% with ZXTI</span>`;
            goBtn.disabled = false;
          } catch (e) { q.textContent = e.message; }
        };
        amt.addEventListener("input", () => { clearTimeout(t); t = setTimeout(quote, 350); });
        sym.addEventListener("change", quote);
        $("#sl-max").addEventListener("click", () => {
          const wei = BigInt(sym.selectedOptions[0].dataset.wei);
          const whole = wei / 10n ** 18n, frac = (wei % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
          amt.value = frac ? `${whole}.${frac}` : `${whole}`;
          quote();
        });
        goBtn.addEventListener("click", async () => {
          err.textContent = "";
          goBtn.disabled = true;
          try {
            const wei = toRaw(amt.value, 18);
            const s = await api(`/v1/sell?symbol=${sym.value}&sharesWei=${wei}&seller=${account}${referrer() ? `&referrer=${referrer()}` : ""}`);
            goBtn.textContent = "Approve in wallet…";
            await waitReceipt(await sendTx(account, s.approveTx));
            goBtn.textContent = "Confirm sale in wallet…";
            const hash = await sendTx(account, s.sellTx);
            goBtn.textContent = "Waiting…";
            await waitReceipt(hash);
            sell.insertAdjacentHTML("beforeend", `<p class="note">Sold. <a href="${EXPLORER}/tx/${hash}" rel="noopener">${short(hash)}</a></p>`);
            goBtn.textContent = "Sell";
          } catch (e) {
            err.textContent = e.message || String(e);
            goBtn.textContent = "Sell";
            goBtn.disabled = false;
          }
        });
      } catch (e) {
        sell.insertAdjacentHTML("beforeend", `<p class="err-text">${esc(e.message || e)}</p>`);
      }
    });
  }

  // ---------- order tracker ----------
  if (Z.page === "order" && Z.order) {
    const tracker = $("#tracker");
    const action = $("#order-action");
    let order = Z.order;

    const draw = () => {
      tracker.innerHTML = `<ol class="stations live">${order.stations.map((s) => `<li class="${s.done ? "done" : ""}"><span class="tick" aria-hidden="true"></span><h3>${esc(s.label)}</h3>${s.tx ? `<a class="mono" href="${EXPLORER}/tx/${s.tx}" rel="noopener">${short(s.tx)}</a>` : ""}<span class="state mono">${s.done ? "done" : "waiting"}</span></li>`).join("")}</ol>`;
      const [, landed, settled] = order.stations;
      if (settled.done) {
        action.innerHTML = `<div class="order-cta">${splitMark(56)}<p>${num(order.received, 4)} ${esc(order.symbol)} received.</p><a class="btn btn-mint" href="/portfolio/${order.recipient}">See portfolio</a></div>`;
        requestAnimationFrame(() => requestAnimationFrame(() => $(".mark.split", action)?.classList.add("open")));
      } else if (order.refunded) {
        action.innerHTML = `<div class="order-cta"><p>Relay refunded this payment to the address it came from.</p></div>`;
      } else if (order.manualSwap && landed.done && !$("#os-go")) {
        action.innerHTML = `<div class="order-cta"><p>The ETH has arrived at ${short(order.recipient)}. One transaction swaps it into ${esc(order.symbol)}.</p><button class="btn btn-mint" type="button" id="os-go">Swap ETH into ${esc(order.symbol)}</button><p class="err-text" id="os-err" role="alert"></p></div>`;
        $("#os-go").addEventListener("click", swapNow);
      }
    };

    async function swapNow() {
      const btn = $("#os-go");
      const err = $("#os-err");
      btn.disabled = true;
      err.textContent = "";
      try {
        const account = await connect(4663);
        if (account.toLowerCase() !== order.recipient.toLowerCase()) throw new Error(`Connect ${short(order.recipient)}, the wallet that received the ETH.`);
        const bal = BigInt(await window.ethereum.request({ method: "eth_getBalance", params: [account, "latest"] }));
        const want = BigInt(order.ethExpected);
        const gas = 300000000000000n;
        const wei = (want < bal - gas ? want : bal - gas);
        if (wei <= 0n) throw new Error("Not enough ETH in the wallet yet.");
        const s = await api(`/v1/swap?symbol=${order.symbol}&recipient=${account}&wei=${wei}${referrer() ? `&referrer=${referrer()}` : ""}`);
        btn.textContent = "Confirm in wallet…";
        await waitReceipt(await sendTx(account, s.tx));
        btn.textContent = "Done";
        poll();
      } catch (e) {
        err.textContent = e.message || String(e);
        btn.disabled = false;
        btn.textContent = `Swap ETH into ${order.symbol}`;
      }
    }

    async function poll() {
      try { order = await api(`/v1/order/${Z.orderId}`); draw(); } catch {}
    }
    draw();
    const iv = setInterval(() => { if (order.stations[2].done || order.refunded) return clearInterval(iv); poll(); }, 6000);
  }
})();
