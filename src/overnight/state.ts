import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { requireCheck, type Target } from "../repair/worktree.ts";

export type Kind = "ui" | "resilience" | Target;
export type Options = { durationMs: number; intervalMs: number; maxRepairs: number; maxModelRequests: number };
export type Occurrence = {
  key: string; kind: string; severity: "critical" | "serious" | "moderate" | "minor";
  id: string; viewport: string; page: string; selector: string | null; rule?: string;
  profile?: string; scenario?: string; screenshot: string; trace?: string; target?: Target;
};
export type Candidate = {
  target: Target; directory: string; patchSha256: string; status: "pending" | "rejected";
  planTraceId: string; traceId: string; callId: string; workerId: string; sessionId: string;
};
export type Stage = {
  kind: Kind; status: "running" | "completed" | "failed" | "skipped";
  startedAt: string; finishedAt?: string; reason?: string; attempts: string[]; useModel: boolean;
  artifact?: string; source?: string; sourceHash?: string; reportHash?: string; observations?: Occurrence[];
  planningFailed?: boolean;
  omega?: { traceId: string; callId: string; tool: string }; candidate?: Candidate;
};
export type Cycle = { number: number; startedAt: string; startedMs: number; stages: Stage[]; finishedAt?: string };
export type Event = {
  time: string; elapsedMs: number; event: string; cycle: number; stage?: Kind; reason?: string; artifact?: string;
  omega?: Stage["omega"]; workerId?: string; delegationTraceId?: string;
};
export type Run = {
  version: 1; id: string; options: Options; head: string; branch: string;
  status: "running" | "paused" | "completed" | "completed-with-errors";
  startedAt: string; updatedAt: string; elapsedMs: number; reservedRequests: number; cooldownUntilMs: number;
  cycles: Cycle[]; events: Event[];
};

export const now = () => new Date().toISOString();
export const isScan = (kind: Kind): kind is "ui" | "resilience" => kind === "ui" || kind === "resilience";
export const stages = (run: Run) => run.cycles.flatMap(cycle => cycle.stages);

export function directory(id: string, root = "artifacts") {
  requireCheck(/^overnight-[a-zA-Z0-9]{6}$/.test(id), "Expected a run ID like overnight-Ab1234, not a path");
  const dir = resolve(root, id);
  requireCheck(lstatSync(root, { throwIfNoEntry: false })?.isDirectory() &&
    lstatSync(dir, { throwIfNoEntry: false })?.isDirectory(), "Unknown run or unsafe artifacts directory");
  return dir;
}

export function createRun(options: Options, head: string, branch: string, root = "artifacts") {
  mkdirSync(root, { recursive: true });
  requireCheck(lstatSync(root).isDirectory(), "Expected a local artifacts folder");
  const dir = mkdtempSync(resolve(root, "overnight-"));
  const startedAt = now();
  const run: Run = { version: 1, id: basename(dir), options, head, branch, startedAt, updatedAt: startedAt,
    status: "paused", elapsedMs: 0, reservedRequests: 0, cooldownUntilMs: 0, cycles: [], events: [] };
  checkpoint(dir, run);
  return dir;
}

export function atomic(dir: string, file: string, data: string) {
  const tmp = join(dir, `${file}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, data, { flag: "wx", flush: true });
    renameSync(tmp, join(dir, file));
  } finally { rmSync(tmp, { force: true }); }
}

export function checkpoint(dir: string, run: Run) {
  atomic(dir, "checkpoint.json", JSON.stringify(run) + "\n");
}

export function load(dir: string): Run {
  const path = join(dir, "checkpoint.json");
  requireCheck(lstatSync(path).isFile(), "Expected a regular checkpoint file");
  const run: Run = JSON.parse(readFileSync(path, "utf8"));
  requireCheck(run.version === 1 && run.id === basename(dir) && Array.isArray(run.cycles) && Array.isArray(run.events) &&
    Number.isFinite(run.elapsedMs) && run.elapsedMs >= 0, "Invalid overnight checkpoint");
  return run;
}

// An OS-backed SQLite lock is released even on a hard kill. Never guess ownership from a lock-file age or PID.
export function acquire(dir: string) {
  const path = join(dir, "owner.sqlite");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  requireCheck(!stat || stat.isFile(), "Unsafe lock file");
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE");
    return () => db.close();
  } catch (error) {
    db.close();
    if (error instanceof Error && /locked|busy/i.test(error.message)) return undefined;
    throw error;
  }
}

export function clock(run: Run) {
  let last = performance.now();
  return () => {
    const stamp = performance.now();
    const delta = Math.floor(stamp - last);
    // A suspended host is not operating time. The heartbeat normally ticks every two seconds.
    if (delta < 60_000) run.elapsedMs += delta;
    last += delta;
    run.updatedAt = now();
  };
}
