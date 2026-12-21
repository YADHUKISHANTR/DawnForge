import { lstatSync } from "node:fs";
import { SonarError } from "../sonar/client.ts";
import { inspect as inspectSonar } from "../sonar/workflow.ts";
import { readRecord, sha256 } from "../sonar/storage.ts";
import { ArtifactDirectory, attemptPattern, scanPattern } from "../artifact-paths.ts";
import { basename, join } from "node:path";
import { agent, tool } from "@future-agi/omega-sdk";
import { startDemo } from "../../demo/site.ts";
import { inspectSite } from "../engine.ts";
import { cli, model, omegaFailure, runInspectionTool } from "../omega.ts";
import { generate } from "../repair/candidate.ts";
import { loadFinding } from "../repair/evidence.ts";
import { git, projectRoot, requireCheck } from "../repair/worktree.ts";
import { inspectResilience } from "../resilience/engine.ts";
import { inspectGame } from "../game/engine.ts";
import { atomic, directory, gameRequests, isScan, load, type Stage } from "./state.ts";
import type { Progress } from "./stages.ts";

// One bounded process per attempt; it can publish only its unique progress file, never the run checkpoint.
const [id, token] = process.argv.slice(2);
requireCheck(process.connected && attemptPattern.test(token), "Expected overnight parent");
const orphaned = () => process.exit(1);
process.once("disconnect", orphaned);
const dir = directory(id);
const run = load(dir);
const active = run.cycles.at(-1)?.stages.at(-1);
requireCheck(active?.status === "running" && active.attempts.at(-1) === token, "Not the current attempt");
const progress: Progress = {};
function publish() {
  atomic(dir, `${token}.json`, JSON.stringify(progress));
}
function remember(path: string) {
  progress.artifact = basename(path);
  publish();
}

async function inspect(stage: Stage) {
  let started = false;
  async function scan() {
    requireCheck(!started, "Inspection already started");
    started = true;
    if (stage.kind === "ui") {
      const demo = await startDemo();
      try { await inspectSite(demo.url, "artifacts", { name: "baseline" }, remember); }
      finally { await demo.close(); }
    } else {
      await inspectResilience("artifacts", undefined, remember);
    }
    return { captured: true };
  }
  if (!stage.useModel) return scan();
  const name = stage.kind === "ui" ? "inspect_ui" : "inspect_resilience";
  const action = tool({ name, description: "Execute this cycle's local Daybreak inspection. No arguments.", execute: scan });
  const lead = agent({ name: "DawnForge overnight lead", model: model.id, tools: [action], toolUseBehavior: "stop_on_first_tool",
    instructions: `Run ${name} exactly once with {}. Do not invent results or request any other operation.` });
  try {
    const { traceId, callId, tool } = await runInspectionTool(lead, `Dispatch ${name} for the current inspection cycle.`, name);
    progress.omega = { traceId, callId, tool };
  } catch (error) {
    if (started) throw error;
    // A provider outage must not stop data collection or cause an already-started browser run to replay.
    progress.modelFailure = omegaFailure(error);
    publish();
    await scan();
  }
}

async function execute(stage: Stage) {
  requireCheck(git(".", "rev-parse", "HEAD").trim() === run.head &&
    git(".", "rev-parse", "--abbrev-ref", "HEAD").trim() === run.branch, "Revision changed");
  if (stage.kind === "sonar") {
    requireCheck(run.options.sonar === "inspect" && !stage.useModel, "SonarQube overnight stages are read-only");
    await inspectSonar(await projectRoot(), undefined, path => {
      progress.reportHash = sha256(readRecord(path, "inspection.json")!);
      remember(path);
    });
    return;
  }
  if (stage.kind === "game") {
    const maxActions = gameRequests(run.options);
    const { report } = await inspectGame({ maxActions, maxRequests: stage.useModel ? maxActions : 0,
      timeoutMs: run.options.gameTimeoutMs ?? 120_000 }, "artifacts", remember);
    if (report.failure) progress.modelFailure = report.failure;
    return;
  }
  if (isScan(stage.kind)) return inspect(stage);
  requireCheck(stage.useModel && (stage.kind === "duplicate" || stage.kind === "overflow" || stage.kind === "beacon") &&
    stage.source && scanPattern.test(stage.source), "Invalid repair source");
  const input = ArtifactDirectory.root().child(stage.source).path();
  const evidence = await loadFinding(stage.kind, input);
  requireCheck(evidence.reportSha256 === stage.sourceHash, "Changed source");
  await generate(stage.kind, input, remember);
}

try {
  await execute(active);
  progress.finished = true;
} catch (error) {
  progress.failure = active.kind === "sonar" ? (error instanceof SonarError ? error.message : "SonarQube inspection failed") :
    isScan(active.kind) ? "inspection failed" : "repair failed";
  if (!isScan(active.kind) && active.kind !== "sonar") {
    const reason = omegaFailure(error);
    if (reason !== "agent run failed") progress.modelFailure = reason;
    // The repair engine saves the plan before it can dispatch Tirion. Only a known pre-plan
    // provider failure can be retried in a later cycle, never an ambiguous worker outcome.
    if (progress.artifact && /quota|rate limit|connection failed|timed out|service unavailable/.test(reason)) {
      const plan = join("artifacts", progress.artifact, "omega-plan.json");
      progress.planningFailed = !lstatSync(plan, { throwIfNoEntry: false });
    }
  }
  process.exitCode = 1;
} finally {
  publish();
  await cli.close();
  process.off("disconnect", orphaned);
  process.disconnect?.();
}
