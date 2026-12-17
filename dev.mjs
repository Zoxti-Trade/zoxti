import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, normalize } from "node:path";
import { handleRequest } from "./worker/src/index.js";

const root = join(import.meta.dirname, "site");
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
  ".xml": "application/xml",
};
const port = Number(process.env.PORT || 8787);
const env = { ZOXTI_ROUTER: process.env.ZOXTI_ROUTER, TOKEN_ADDRESS: process.env.TOKEN_ADDRESS };

async function assets(request) {
  const rel = normalize(new URL(request.url).pathname).replace(/^[\\/]+/, "");
  if (rel.includes("..")) return new Response("Not found", { status: 404 });
  try {
    const file = await readFile(join(root, rel));
    return new Response(file, { headers: { "content-type": types[extname(rel)] || "application/octet-stream" } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:" + port);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const request = new Request(url, {
    method: req.method,
    headers: req.headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
  });
  try {
    const out = await handleRequest(request, env, assets);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (err) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(err?.stack || err));
  }
}).listen(port, () => console.log("http://127.0.0.1:" + port));
