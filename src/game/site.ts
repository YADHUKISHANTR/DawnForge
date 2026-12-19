import { hash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { requireCheck } from "../repair/worktree.ts";

export const objective = "Collect three energy cells, then reach the exit to light the relay.";
export const gameFile = "src/game/rules.js";
const assets = new Map([
  ["", ["index.html", "text/html"]], ["beacon.css", ["beacon.css", "text/css"]],
  ["play.js", ["play.js", "text/javascript"]], ["rules.js", ["rules.js", "text/javascript"]],
]);
export async function gameFingerprint() {
  const parts = await Promise.all([...assets.values()].map(([file]) => readFile(new URL(file, import.meta.url))));
  return hash("sha256", JSON.stringify(parts.map(part => hash("sha256", part))));
}

export async function serveGame(req: IncomingMessage, res: ServerResponse, rules?: Buffer) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const asset = assets.get(url.pathname.slice("/beacon/".length));
  if (req.method !== "GET" || !url.pathname.startsWith("/beacon/") || !asset) {
    res.writeHead(404).end();
    return;
  }
  const [file, mime] = asset;
  const data = file === "rules.js" && rules ? rules : await readFile(new URL(file, import.meta.url));
  res.writeHead(200, { "Content-Type": `${mime}; charset=utf-8`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
  res.end(data);
}

export async function startGame(rules?: Buffer, port = 0) {
  const server = createServer((req, res) => {
    if (req.headers.host !== `127.0.0.1:${req.socket.localPort}`) { res.writeHead(403).end(); return; }
    serveGame(req, res, rules).catch(() => res.writeHead(500).end());
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  requireCheck(address && typeof address === "object", "Beacon Run did not start");
  return { url: `http://127.0.0.1:${address.port}/beacon/`, async close() { await server[Symbol.asyncDispose](); } };
}
