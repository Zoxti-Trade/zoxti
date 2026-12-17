const base = process.env.BASE || "http://127.0.0.1:8787";
const paths = [
  "/", "/markets", "/s/NVDA", "/s/tsla", "/sell", "/portfolio",
  "/portfolio/0xdac1904d823f7d6bcaaf431ceee40c934fed321b", "/partners", "/token", "/docs",
  "/order/0x0000000000000000000000000000000000000001", "/nope", "/sitemap.xml", "/robots.txt",
  "/og.svg", "/og/s/NVDA.svg", "/assets/zoxti.css", "/assets/app.js", "/favicon.svg",
  "/v1/markets", "/v1/quote?symbol=NVDA&source=BTC&amount=1000000",
];
let fail = 0;
for (const p of paths) {
  const t = Date.now();
  const r = await fetch(base + p, { redirect: "manual" });
  const body = await r.text();
  const ms = Date.now() - t;
  const notes = [];
  if ((r.headers.get("content-type") || "").includes("text/html")) {
    if (!body.includes("{CA}")) notes.push("NO {CA}");
    const h1 = (body.match(/<h1/g) || []).length;
    if (h1 !== 1) notes.push(`h1=${h1}`);
    if (/github\.com/.test(body)) notes.push("github link");
  }
  const expected = p === "/nope" ? 404 : p === "/s/tsla" ? 301 : 200;
  if (r.status !== expected || notes.length) fail++;
  console.log(String(r.status).padEnd(4), String(ms).padStart(5) + "ms", p, notes.join(" "));
}
const css = await (await fetch(base + "/assets/zoxti.css")).text();
const js = await (await fetch(base + "/assets/app.js")).text();
for (const banned of ["Inter", "Geist", "Space Grotesk", "Fraunces", "IBM Plex", "JetBrains", "backdrop-filter", "gradient(", "box-shadow", "@keyframes pulse"]) {
  if (css.includes(banned)) { fail++; console.log("BANNED in css:", banned); }
}
console.log("app.js bytes", js.length, "css bytes", css.length);
process.exit(fail ? 1 : 0);
