import { hash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { observation, summary } from "../overnight/report.ts";
import { acquire, directory, load, type Stage } from "../overnight/state.ts";
import type { BookingReport, UiReport } from "../repair/evidence.ts";
import { requireCheck } from "../repair/worktree.ts";

export const runPattern = /^overnight-[a-zA-Z0-9]{6}$/;
export const repairPattern = /^repair-(duplicate|overflow)-[a-zA-Z0-9]{6}$/;
export const scanPattern = /^(run|resilience)-[a-zA-Z0-9]{6}$/;
export const digest = (bytes: Buffer) => hash("sha256", bytes);

// Only generated names and fixed filenames, never a filesystem path from the browser.
export function folder(...parts: string[]) {
  let path = resolve("artifacts");
  for (const name of ["", ...parts]) {
    requireCheck(!name || /^[\w-]+$/.test(name), "Invalid directory");
    path = join(path, name);
    requireCheck(lstatSync(path).isDirectory() && realpathSync.native(path) === path, "Unsafe directory");
  }
  return path;
}

export function ids(pattern: RegExp) {
  return readdirSync(folder(), { withFileTypes: true }).filter(d => d.isDirectory() && pattern.test(d.name)).map(d => d.name);
}

export function artifactFile(dir: string, name: string) {
  requireCheck(/^[\w-]+\.(json|png|patch)$/.test(name) || name === "bookings.sqlite", "Invalid filename");
  const path = join(dir, name);
  const stat = lstatSync(path);
  requireCheck(stat.isFile() && stat.nlink === 1 && stat.size <= 32_000_000 && realpathSync.native(path) === path,
    "Unsafe file");
  return path;
}

export function bytes(dir: string, name: string) {
  return readFileSync(artifactFile(dir, name));
}

export function optional(dir: string, name: string) {
  if (!lstatSync(join(dir, name), { throwIfNoEntry: false })) return;
  return JSON.parse(bytes(dir, name).toString("utf8"));
}

export function capture(dir: string, filename: string, expected?: string) {
  requireCheck(/^[\w-]+\.png$/.test(filename), "Invalid screenshot");
  const image = bytes(dir, filename);
  requireCheck(image.toString("hex", 0, 8) === "89504e470d0a1a0a" && (!expected || expected === digest(image)), "Bad screenshot");
  return image;
}

export function snapshot(id: string) {
  requireCheck(runPattern.test(id), "Invalid run ID");
  const dir = directory(id, folder());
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
    findings: data.findings, repairs: data.cycles.flatMap(c => c.stages.flatMap(s =>
      s.artifact && repairPattern.test(s.artifact) ? [s.artifact] : [])) };
}

export function inspection(dir: string, checksum: string): BookingReport | UiReport {
  const raw = bytes(dir, "inspection.json");
  requireCheck(digest(raw) === checksum, "Changed inspection");
  return JSON.parse(raw.toString("utf8"));
}

function evidence(stage: Stage, key: string, index: number) {
  requireCheck(stage.status === "completed" && stage.artifact && scanPattern.test(stage.artifact) && stage.reportHash,
    "Missing inspection");
  const item = stage.observations?.filter(o => o.key === key)[index];
  const dir = folder(stage.artifact);
  const report = inspection(dir, stage.reportHash);
  const finding = report.findings.find(f => f.id === item?.id && f.screenshot === item.screenshot && observation(f).key === key);
  requireCheck(finding, "Missing finding");
  const { id, detail, steps, screenshot, viewport } = finding;
  return { dir, id, detail, steps, screenshot, viewport, trace: "trace" in finding ? finding.trace : undefined };
}

export function findingAt(id: string, key: string, index: number) {
  const run = load(directory(id, folder()));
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
