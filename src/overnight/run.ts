import { join } from "node:path";
import type { ArtifactDirectory } from "../artifact-paths.ts";
import { git, projectRoot, RepairError, requireCheck } from "../repair/worktree.ts";
import { parseOptions } from "./options.ts";
import { summary } from "./report.ts";
import { operate } from "./runner.ts";
import { acquire, createRun, directory, load, type Run } from "./state.ts";

function print(run: Run, status: string = run.status) {
  const report = summary(run);
  console.log(JSON.stringify({ id: run.id, status, startedAt: run.startedAt, updatedAt: run.updatedAt,
    elapsedMs: run.elapsedMs, durationMs: run.options.durationMs, downtimeMs: report.downtimeMs,
    completedCycles: report.completedCycles, inspections: report.inspectionsCompleted, findings: report.uniqueFindings,
    lastStage: run.cycles.at(-1)?.stages.at(-1)?.kind, pendingApprovals: report.pendingApprovals,
    failures: report.failures.length, recoveries: report.recoveries.length,
    summary: join("artifacts", run.id, "summary.json") }, null, 2));
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  let dir: ArtifactDirectory;
  if (action === "resume" || action === "status") {
    requireCheck(args.length === 1, `Usage: npm.cmd run overnight:${action} -- overnight-RUNID`);
    dir = directory(args[0]);
    if (action === "status") {
      const run = load(dir);
      if (run.status !== "running") return print(run);
      const release = acquire(dir);
      release?.();
      return print(run, release ? "interrupted" : "running");
    }
    await projectRoot();
  } else {
    requireCheck(action === "dev" || action === "start", "Expected start, dev, resume or status");
    const options = parseOptions(action === "dev", args);
    const root = await projectRoot();
    requireCheck(!git(root, "status", "--porcelain", "--", "demo"), "Expected a clean demo at HEAD");
    dir = createRun(options, git(root, "rev-parse", "HEAD").trim(), git(root, "rev-parse", "--abbrev-ref", "HEAD").trim());
  }
  console.log(`Overnight run: ${dir.id}`);
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  const run = await operate(dir, stop.signal);
  print(run);
  if (run.status === "completed-with-errors") process.exitCode = 1;
}

try { await main(); }
catch (error) {
  console.error(error instanceof RepairError ? error.message : "Overnight run failed. Check Git, checkpoint integrity and local storage.");
  process.exitCode = 1;
}
