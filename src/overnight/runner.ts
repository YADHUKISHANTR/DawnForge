import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { ArtifactDirectory } from "../artifact-paths.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { git, requireCheck } from "../repair/worktree.ts";
import { validateOptions } from "./options.ts";
import { publish, record } from "./report.ts";
import { checkedCandidate, collect, launch, progress, type Progress } from "./stages.ts";
import { acquire, checkpoint, clock, engines, gameRequests, isScan, load, now, stages, type Cycle, type Kind, type Run, type Stage } from "./state.ts";

export function order(run: Run, cycle: Cycle): Kind[] {
  const selected = engines(run.options);
  return [...selected, ...(["duplicate", "overflow", "beacon"] as const).filter(target =>
    selected.includes(target === "duplicate" ? "resilience" : target === "overflow" ? "ui" : "game")),
    ...(run.options.sonar === "inspect" && cycle.number === 1 ? ["sonar" as const] : [])];
}

export function nextStage(run: Run, cycle: Cycle, kind: Kind): Stage {
  const stage: Stage = { kind, status: "running", startedAt: now(), attempts: [], useModel: false };
  if (isScan(kind) || kind === "sonar") return stage;
  const source = cycle.stages.find(s => s.status === "completed" && s.observations?.some(f => f.target === kind));
  const repairs = stages(run).filter(s => !isScan(s.kind) && s.kind !== "sonar" && s.attempts.length);
  if (!source) stage.reason = "no verified target";
  else if (repairs.some(s => s.kind === kind && !s.planningFailed)) stage.reason = "already attempted for this revision";
  else if (repairs.length >= run.options.maxRepairs) stage.reason = "repair limit";
  else {
    stage.source = source.artifact;
    stage.sourceHash = source.reportHash;
  }
  return stage;
}

// Reserve the worst case BEFORE dispatch. A crash cannot give back requests that may already have been spent.
export function reserve(run: Run, stage: Stage) {
  if (stage.reason || stage.kind === "sonar") return;
  const cost = stage.kind === "game" ? gameRequests(run.options) : isScan(stage.kind) ? 3 : 16; // selection x3, or plan x3 + delegate x3 + Tirion x10
  if (stage.kind === "game" && stages(run).some(s => s.kind === "game" && (s !== stage ? s.useModel || s.reason === "autonomous episode already attempted; local replay only" : s.attempts.length > 0))) {
    stage.reason = "autonomous episode already attempted; local replay only";
  } else if (run.elapsedMs < run.cooldownUntilMs) stage.reason = "provider cooldown";
  else if (run.reservedRequests + cost > run.options.maxModelRequests) stage.reason = "model request limit";
  else {
    stage.useModel = true;
    run.reservedRequests += cost;
  }
}

type Log = (event: string, stage?: Stage, reason?: string) => void;

export async function settle(dir: ArtifactDirectory, run: Run, stage: Stage, log: Log, recovering: boolean, failure?: string) {
  let result: Progress = {};
  try {
    result = await progress(dir, stage);
    if (result.modelFailure) {
      const delay = /quota|rate limit|authentication/.test(result.modelFailure) ? 1_800_000 : 300_000;
      run.cooldownUntilMs = run.elapsedMs + delay;
      log("model.failed", stage, result.modelFailure);
    }
    await collect(stage, result, dirname(dir.path()));
  } catch {
    // Never replay a possibly submitted repair. Its unique worktree and any partial receipts remain for review.
    if (recovering && (isScan(stage.kind) || stage.kind === "sonar") && stage.attempts.length < 2 && !result.finished && !result.failure) {
      log("scan.retry", stage, "incomplete inspection after interruption");
      return false;
    }
    stage.status = "failed";
    if (!isScan(stage.kind) && stage.kind !== "sonar" && result.planningFailed && result.modelFailure) stage.planningFailed = true;
    stage.finishedAt = now();
    stage.reason = result.failure ?? failure ?? (recovering ? "incomplete interrupted stage" : "missing or invalid evidence");
    log("stage.failed", stage, stage.reason);
    return true;
  }
  if (failure || result.failure) log("worker.failed", stage, failure ?? result.failure);
  if (stage.useModel && isScan(stage.kind) && stage.kind !== "game" && !stage.omega && !result.modelFailure) {
    log("model.failed", stage, "inspection saved without an Omega receipt");
  }
  if (stage.kind === "game" && ["failed", "timeout"].includes(stage.game?.outcome ?? "")) {
    log("game.autonomy.failed", stage, "Autonomous episode did not finish; independently verified evidence is retained");
  }
  stage.status = "completed";
  stage.finishedAt = now();
  log(recovering || failure ? "stage.recovered" : "stage.completed", stage);
  return true;
}

async function dispatch(dir: ArtifactDirectory, run: Run, stage: Stage, log: Log) {
  reserve(run, stage);
  if (stage.reason && !isScan(stage.kind)) {
    stage.status = "skipped";
    stage.finishedAt = now();
    log("stage.skipped", stage, stage.reason);
    return;
  }
  stage.attempts.push(randomUUID());
  log("stage.started", stage);
  if (!stage.useModel && stage.kind !== "sonar") log("model.skipped", stage, stage.reason);
  const failure = await launch(run, stage).catch(() => "worker start failed");
  await settle(dir, run, stage, log, false, failure);
}

async function cycleStep(dir: ArtifactDirectory, run: Run, cycle: Cycle, log: Log) {
  const last = cycle.stages.at(-1);
  if (last?.status === "running") {
    if (await settle(dir, run, last, log, true)) return;
    last.useModel = false;
    last.reason = undefined;
    last.artifact = undefined;
    await dispatch(dir, run, last, log);
    return;
  }
  const kind = order(run, cycle)[cycle.stages.length];
  if (!kind) {
    cycle.finishedAt = now();
    const failed = cycle.stages.some(s => isScan(s.kind) && s.status !== "completed");
    log(failed ? "cycle.failed" : "cycle.completed");
    return;
  }
  const stage = nextStage(run, cycle, kind);
  cycle.stages.push(stage);
  await dispatch(dir, run, stage, log);
}

export async function validateQueue(run: Run, log: Log) {
  for (const stage of stages(run)) {
    if (stage.candidate?.status !== "pending") continue;
    try { await checkedCandidate(stage, stage.candidate.directory); }
    catch {
      stage.candidate.status = "rejected";
      log("candidate.failed", stage, "stale or invalid candidate");
    }
  }
}

async function schedule(dir: ArtifactDirectory, run: Run, log: Log, signal: AbortSignal) {
  while (!signal.aborted) {
    const cycle = run.cycles.at(-1);
    if (cycle && !cycle.finishedAt) {
      await cycleStep(dir, run, cycle, log);
      continue;
    }
    const remaining = run.options.durationMs - run.elapsedMs;
    if (remaining <= 0) break;
    const wait = cycle ? cycle.startedMs + run.options.intervalMs - run.elapsedMs : 0;
    if (wait > 0) {
      await sleep(Math.min(wait, remaining), undefined, { signal }).catch(error => {
        if (!signal.aborted) throw error;
      });
      // The next heartbeat may be up to two seconds away.
      if (!signal.aborted) log("interval.elapsed");
      continue;
    }
    run.cycles.push({ number: run.cycles.length + 1, startedAt: now(), startedMs: run.elapsedMs, stages: [] });
    log("cycle.started");
  }
}

export async function operate(dir: ArtifactDirectory, signal: AbortSignal) {
  const release = acquire(dir);
  requireCheck(release, "Another worker owns this overnight run");
  try {
    const run = load(dir);
    validateOptions(run.options);
    if (run.status === "completed" || run.status === "completed-with-errors") {
      publish(dir, run);
      return run;
    }
    const tick = clock(run);
    const log: Log = (event, stage, reason) => {
      tick();
      record(dir, run, event, stage, reason);
    };
    await validateQueue(run, log);
    if (git(".", "rev-parse", "HEAD").trim() !== run.head || git(".", "rev-parse", "--abbrev-ref", "HEAD").trim() !== run.branch) {
      run.status = "paused";
      log("revision.failed", undefined, "base revision changed");
      requireCheck(false, "Run branch or revision changed; restore the original checkout before resuming");
    }
    run.status = "running";
    log(run.events.length ? "run.recovered" : "run.started");
    const heartbeat = setInterval(() => { tick(); checkpoint(dir, run); }, 2_000);
    try {
      await schedule(dir, run, log, signal);
      await validateQueue(run, log);
    } finally { clearInterval(heartbeat); }
    if (signal.aborted) run.status = "paused";
    else run.status = run.events.some(e => e.event.endsWith(".failed")) ? "completed-with-errors" : "completed";
    log(`run.${run.status}`);
    return run;
  } finally { release(); }
}
