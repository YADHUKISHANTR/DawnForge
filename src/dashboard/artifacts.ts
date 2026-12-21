import { hash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { ArtifactDirectory, repairPattern, runPattern, scanPattern } from "../artifact-paths.ts";
import { gameObservation, observation, summary } from "../overnight/report.ts";
import { acquire, directory, load, type Stage } from "../overnight/state.ts";
import { objective } from "../game/site.ts";
import type { GameReport } from "../game/engine.ts";
import type { BookingReport, UiReport } from "../repair/evidence.ts";
import { requireCheck } from "../repair/worktree.ts";

export { runPattern, repairPattern, scanPattern };
export const digest = (bytes: Buffer) => hash("sha256", bytes);

export function folder(...ids: string[]) {
  return ids.reduce((dir, id) => dir.child(id), ArtifactDirectory.root());
}

export function ids(pattern: RegExp) {
  return readdirSync(folder().path(), { withFileTypes: true }).filter(d => d.isDirectory() && pattern.test(d.name)).map(d => d.name);
}

export function bytes(dir: ArtifactDirectory, name: string) {
  return readFileSync(dir.dashboardFile(name)!);
}

export function optionalBytes(dir: ArtifactDirectory, name: string) {
  const path = dir.dashboardFile(name, true);
  return path === undefined ? undefined : readFileSync(path);
}

export function optional(dir: ArtifactDirectory, name: string) {
  const raw = optionalBytes(dir, name);
  if (raw !== undefined) return JSON.parse(raw.toString("utf8"));
}

export function capture(dir: ArtifactDirectory, filename: string, expected?: string) {
  const image = readFileSync(dir.screenshot(filename));
  requireCheck(image.toString("hex", 0, 8) === "89504e470d0a1a0a" && (!expected || expected === digest(image)), "Bad screenshot");
  return image;
}

export function snapshot(id: string) {
  requireCheck(runPattern.test(id), "Invalid run ID");
  const dir = directory(id);
  const run = load(dir);
  let status: string = run.status;
  if (status === "running" || status === "paused") {
    const release = acquire(dir);
    if (!release) status = "running";
    else {
      release();
      status = run.events.length ? "interrupted" : "pending";
      if (optional(dir, "dashboard-failure.json")?.updatedAt === run.updatedAt) status = "failed";
    }
  }
  const data = summary(run);
  return { run, data, status };
}

export function history() {
  return ids(runPattern).map(id => {
    try {
      const { data, status } = snapshot(id);
      const { startedAt, elapsedMs, completedCycles, inspectionsCompleted, uniqueFindings, branch, head } = data;
      return { id, status, startedAt, elapsedMs, completedCycles, inspectionsCompleted, uniqueFindings, branch, head };
    } catch { return { id, status: "failed", unreadable: true }; }
  }).sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? "", "en"));
}

export function runDetail(id: string) {
  const { data, run, status } = snapshot(id);
  const { head, branch, elapsedMs, downtimeMs, completedCycles, inspectionsCompleted, startedAt, updatedAt,
    recurringFindings, uniqueFindings } = data;
  const events = run.events.map(e => ({ time: e.time, cycle: e.cycle, event: e.event, stage: e.stage, reason: e.reason,
    artifact: e.artifact, traceId: e.omega?.traceId ?? e.delegationTraceId, workerId: e.workerId }));
  return { id, status, head, branch, startedAt, updatedAt, elapsedMs, downtimeMs, completedCycles, inspectionsCompleted,
    recurringFindings, uniqueFindings, events, durationMs: run.options.durationMs, intervalMs: run.options.intervalMs,
    maxModelRequests: run.options.maxModelRequests, maxRepairs: run.options.maxRepairs,
    engines: run.options.engines ?? ["ui", "resilience"],
    sonar: data.sonar,
    games: run.cycles.flatMap(c => c.stages.flatMap(s => s.kind === "game" ? [{ ...s.game, status: s.status, artifact: s.artifact, cycle: c.number }] : [])),
    findings: data.findings, repairs: data.cycles.flatMap(c => c.stages.flatMap(s =>
      s.artifact && repairPattern.test(s.artifact) ? [s.artifact] : [])) };
}

export function inspection(dir: ArtifactDirectory, checksum: string): BookingReport | UiReport {
  const raw = bytes(dir, "inspection.json");
  requireCheck(digest(raw) === checksum, "Changed inspection");
  return JSON.parse(raw.toString("utf8"));
}

function evidence(stage: Stage, key: string, index: number) {
  requireCheck(stage.status === "completed" && stage.artifact && scanPattern.test(stage.artifact) && stage.reportHash,
    "Missing inspection");
  const item = stage.observations?.filter(o => o.key === key)[index];
  const dir = folder(stage.artifact);
  if (stage.kind === "game") {
    const raw = bytes(dir, "inspection.json");
    requireCheck(digest(raw) === stage.reportHash, "Changed game inspection");
    const report: GameReport = JSON.parse(raw.toString("utf8"));
    const f = report.findings.find(f => f.id === item?.id && f.screenshot === item.screenshot && gameObservation(f).key === key);
    requireCheck(f?.reproduction === "verified" && /^[a-f0-9]{64}$/.test(f.screenshotSha256), "Missing game finding");
    return { dir, id: f.id, detail: `Expected: ${f.expected}. Observed: ${f.observed}.`, steps: f.inputs,
      screenshot: f.screenshot, screenshotSha256: f.screenshotSha256, viewport: f.viewport, trace: undefined };
  }
  const report = inspection(dir, stage.reportHash);
  const finding = report.findings.find(f => f.id === item?.id && f.screenshot === item.screenshot && observation(f).key === key);
  requireCheck(finding, "Missing finding");
  const { id, detail, steps, screenshot, viewport } = finding;
  return { dir, id, detail, steps, screenshot, viewport, screenshotSha256: undefined, trace: "trace" in finding ? finding.trace : undefined };
}

export function gameDetail(id: string) {
  requireCheck(/^game-[a-zA-Z0-9]{6}$/.test(id), "Invalid game ID");
  const dir = folder(id);
  const report: GameReport = optional(dir, "inspection.json");
  requireCheck(report?.version === 1 && Array.isArray(report.actions) && report.actions.length <= 30 &&
    Array.isArray(report.findings) && report.findings.length <= 12, "Invalid game evidence");
  return { dir, report: { ...report, objective }, id };
}

export function gameHistory() {
  return ids(/^game-[a-zA-Z0-9]{6}$/).flatMap(id => {
    try {
      const { report } = gameDetail(id);
      return [{ id, outcome: report.outcome, startedAt: report.startedAt, mode: report.mode }];
    } catch { return []; }
  }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function findingAt(id: string, key: string, index: number) {
  const run = load(directory(id));
  for (const cycle of run.cycles) {
    for (const stage of cycle.stages) {
      if (stage.status !== "completed") continue;
      const count = stage.observations?.filter(o => o.key === key).length ?? 0;
      if (index < count) return evidence(stage, key, index);
      index -= count;
    }
  }
  throw new Error("Missing occurrence");
}
