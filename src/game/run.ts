import { cli } from "../omega.ts";
import { requireCheck } from "../repair/worktree.ts";
import { gameDefaults, inspectGame } from "./engine.ts";
import { startGame } from "./site.ts";

const [mode, ...args] = process.argv.slice(2);
try {
  if (mode === "serve" && !args.length) {
    const site = await startGame(undefined, 4318);
    console.log(`Beacon Run: ${site.url}`);
    process.once("SIGINT", () => site.close().catch(() => { process.exitCode = 1; }));
    process.once("SIGTERM", () => site.close().catch(() => { process.exitCode = 1; }));
  } else {
    requireCheck(mode === "local" || mode === "live", "Usage: npm run game -- serve|local|live [--actions N --requests N --timeout-ms N]");
    const options = { ...gameDefaults, maxRequests: mode === "local" ? 0 : 8 };
    const keys = new Map([["--actions", "maxActions"], ["--requests", "maxRequests"], ["--timeout-ms", "timeoutMs"]] as const);
    for (let i = 0; i < args.length; i += 2) {
      const key = keys.get(args[i] as "--actions");
      requireCheck(key && /^\d+$/.test(args[i + 1]) && keys.delete(args[i] as "--actions"), "Invalid or duplicate game option");
      options[key] = Number(args[i + 1]);
    }
    requireCheck(mode !== "local" || options.maxRequests === 0, "Local mode cannot request a model");
    const { report } = await inspectGame(options, undefined, dir => console.log(`Game artifacts: ${dir}`));
    console.log(JSON.stringify({ outcome: report.outcome, requests: report.requests, actions: report.actions.map(a => a.action),
      findings: report.findings.map(f => f.kind), failure: report.failure }));
    if (report.outcome === "failed" || report.outcome === "timeout") process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Beacon Run failed");
  process.exitCode = 1;
} finally { await cli.close(); }
