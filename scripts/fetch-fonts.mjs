import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "site", "assets");
fs.mkdirSync(path.join(site, "fonts"), { recursive: true });

const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36";
const css = await (await fetch(
  "https://fonts.googleapis.com/css2?family=Geologica:wght@400;500;600&family=Red+Hat+Mono:wght@400;500&display=swap",
  { headers: { "user-agent": ua } },
)).text();

let out = "";
for (const block of css.split("/* ").slice(1)) {
  if (block.split(" */")[0].trim() !== "latin") continue;
  const family = block.match(/font-family: '([^']+)'/)[1];
  const weight = block.match(/font-weight: (\d+)/)[1];
  const url = block.match(/url\((https:[^)]+)\)/)[1];
  const range = block.match(/unicode-range: ([^;]+);/)[1];
  const name = `${family.replace(/ /g, "")}-${weight}.woff2`;
  fs.writeFileSync(path.join(site, "fonts", name), Buffer.from(await (await fetch(url)).arrayBuffer()));
  out += `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(/assets/fonts/${name}) format('woff2');unicode-range:${range}}\n`;
  console.log(name);
}
fs.writeFileSync(path.join(site, "fonts.css"), out);
