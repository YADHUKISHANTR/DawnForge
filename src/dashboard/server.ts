import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { projectRoot, requireCheck } from "../repair/worktree.ts";
import { actions, Conflict, type Input } from "./actions.ts";
import { startGame } from "../game/site.ts";
import { capture, findingAt, folder, gameDetail, gameHistory, history, runDetail } from "./artifacts.ts";
import { comparison, repairs } from "./repairs.ts";
import { sonarHistory } from "./sonar.ts";

const assets = new Map(Object.entries({
  "/": "text/html", "/style.css": "text/css", "/icons.svg": "image/svg+xml",
  "/app.js": "text/javascript", "/game.js": "text/javascript", "/ui.js": "text/javascript", "/views.js": "text/javascript", "/report.js": "text/javascript", "/sonar.js": "text/javascript",
}));

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(value));
}

async function body(req: IncomingMessage): Promise<Input> {
  const size = Number(req.headers["content-length"]);
  requireCheck(req.headers["content-type"] === "application/json" && Number.isInteger(size) && size > 0 && size <= 2048,
    "Expected a small JSON body");
  let text = "";
  for await (const chunk of req.setEncoding("utf8")) text += chunk;
  return JSON.parse(text);
}

export async function startDashboard(port = 0) {
  await projectRoot();
  await mkdir("artifacts", { recursive: true });
  folder();
  const key = randomBytes(32).toString("hex");
  const commands = actions();
  const demo = await startGame();
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const path = req.url ?? "";
    const host = `127.0.0.1:${req.socket.localPort}`;
    const headers = req.headers;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    if (headers.host !== host || (headers.origin && headers.origin !== `http://${host}`) ||
        (headers["sec-fetch-site"] && !["same-origin", "none"].includes(headers["sec-fetch-site"]))) {
      return json(res, 403, { error: "Local requests only." });
    }
    const mime = assets.get(path);
    if (req.method === "GET" && mime) {
      const file = path === "/" ? "/index.html" : path;
      const data = await readFile(new URL(`./web${file}`, import.meta.url));
      res.writeHead(200, { "Content-Type": `${mime}; charset=utf-8` }).end(data);
      return;
    }
    if (headers["x-dawnforge"] !== key || (req.method === "POST" && headers.origin !== `http://${host}`)) {
      return json(res, 403, { error: "Open the private link from the dashboard terminal." });
    }
    const send = (data: unknown) => json(res, 200, data);
    const png = (data: Buffer) => res.writeHead(200, { "Content-Type": "image/png" }).end(data);
    if (req.method === "GET") {
      if (path === "/api/runs") return send(history());
      if (path === "/api/sonar") return send(sonarHistory());
      if (path === "/api/game") return send({ demo: demo.url, episodes: gameHistory() });
      const game = /^\/api\/game\/(game-[a-zA-Z0-9]{6})(?:\/(preview|G[1-9]\d*))?$/.exec(path);
      if (game) {
        const { dir, report, id } = gameDetail(game[1]);
        if (!game[2]) return send({ id, ...report });
        const item = game[2] === "preview" ? { screenshot: report.preview, screenshotSha256: report.previewSha256 } : report.findings.find(f => f.id === game[2]);
        requireCheck(item?.screenshot && /^[a-f0-9]{64}$/.test(item.screenshotSha256 ?? ""), "Missing game screenshot");
        return png(capture(dir, item.screenshot, item.screenshotSha256));
      }
      if (path === "/api/repairs") return send(await repairs());
      const run = /^\/api\/runs\/(overnight-[a-zA-Z0-9]{6})$/.exec(path);
      if (run) return send(runDetail(run[1]));
      const evidence = /^\/api\/evidence\/(overnight-[a-zA-Z0-9]{6})\/([a-f0-9]{64})\/(\d{1,6})(\/image)?$/.exec(path);
      if (evidence) {
        const { dir, ...item } = findingAt(evidence[1], evidence[2], Number(evidence[3]));
        return evidence[4] ? png(capture(dir, item.screenshot, item.screenshotSha256)) : send(item);
      }
      const repair = /^\/api\/repairs\/(repair-(?:overflow|duplicate|beacon)-[a-zA-Z0-9]{6})(?:\/(before|after))?$/.exec(path);
      if (repair) return repair[2] ? png(comparison(repair[1], repair[2])) : send(await commands.review(repair[1]));
    }
    const action = /^\/api\/(start|resume|apply|reject)$/.exec(path);
    if (req.method === "POST" && action) return send(await commands.execute(action[1], await body(req)));
    json(res, 404, { error: "Unknown dashboard route." });
  }
  const server = createServer({ requestTimeout: 10_000 }, (req, res) => {
    serve(req, res).catch(error => {
      if (error instanceof Conflict) json(res, 409, { error: error.message });
      else json(res, 400, { error: "Invalid request or unavailable evidence. Check the run and try again." });
    });
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening").catch(async error => { await demo.close(); throw error; });
  const address = server.address();
  requireCheck(address && typeof address === "object", "Could not start local server");
  return { url: `http://127.0.0.1:${address.port}/#${key}`, async close() {
    await server[Symbol.asyncDispose]();
    await Promise.all([commands.close(), demo.close()]);
  } };
}
