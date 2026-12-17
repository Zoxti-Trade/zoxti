import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OG_PATHS, ogName } from "../worker/src/pages.js";

const base = process.env.BASE || "http://127.0.0.1:8787";
const chrome = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "site", "assets", "og");
fs.mkdirSync(out, { recursive: true });

for (const p of OG_PATHS) {
  const file = path.join(out, `${ogName(p)}.png`);
  const src = `${base}/og${p === "/" ? "" : p}.svg`;
  execFileSync(chrome, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--virtual-time-budget=8000",
    "--window-size=1200,630", `--screenshot=${file}`, src,
  ], { stdio: "ignore" });
  console.log(ogName(p), fs.statSync(file).size);
}
