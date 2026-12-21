import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ArtifactDirectory, attemptPattern, runPattern, workspaceArtifacts } from "../artifact-paths.ts";
import { requireCheck, type Target } from "../repair/worktree.ts";
import type { Inspection as SonarInspection } from "../sonar/client.ts";

export type Engine = "ui" | "resilience" | "game";
export type Kind = Engine | Target | "sonar";
export type Options = { durationMs: number; intervalMs: number; maxRepairs: number; maxModelRequests: number;
  engines?: Engine[]; gameActions?: number; gameTimeoutMs?: number; sonar?: "inspect" };
export const engines = (options: Options): Engine[] => options.engines ?? ["ui", "resilience"];
export const gameRequests = (options: Options) => options.gameActions ?? 8;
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
  sonar?: SonarInspection;
  planningFailed?: boolean;
  game?: { mode: string; outcome: string; requests: number; actions: number };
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
export const isScan = (kind: Kind): kind is Engine => kind === "ui" || kind === "resilience" || kind === "game";
export const stages = (run: Run) => run.cycles.flatMap(cycle => cycle.stages);

export function directory(id: string) {
  requireCheck(typeof id === "string" && runPattern.test(id), "Expected a run ID like overnight-Ab1234, not a path");
  return ArtifactDirectory.root().child(id);
}

export function createRun(options: Options, head: string, branch: string, trustedRoot = workspaceArtifacts()) {
  mkdirSync(trustedRoot, { recursive: true });
  const root = ArtifactDirectory.root(trustedRoot);
  const id = basename(mkdtempSync(join(root.path(), "overnight-")));
  const dir = root.child(id);
  const startedAt = now();
  const run: Run = { version: 1, id, options, head, branch, startedAt, updatedAt: startedAt,
    status: "paused", elapsedMs: 0, reservedRequests: 0, cooldownUntilMs: 0, cycles: [], events: [] };
  checkpoint(dir, run);
  return dir;
}

const stateFiles = new Set(["checkpoint.json", "summary.json", "events.jsonl", "dashboard-failure.json"]);

export function atomic(dir: ArtifactDirectory, file: string, data: string) {
  requireCheck(dir.id && runPattern.test(dir.id) && (stateFiles.has(file) ||
    file.endsWith(".json") && attemptPattern.test(file.slice(0, -5))), "Invalid overnight state file");
  const path = dir.path();
  const tmp = join(path, `${file}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, data, { flag: "wx", flush: true });
    renameSync(tmp, join(path, file));
  } finally { rmSync(tmp, { force: true }); }
}

export function checkpoint(dir: ArtifactDirectory, run: Run) {
  atomic(dir, "checkpoint.json", JSON.stringify(run) + "\n");
}

export function load(dir: ArtifactDirectory): Run {
  const run: Run = JSON.parse(readFileSync(dir.checkpoint(), "utf8"));
  requireCheck(run.version === 1 && run.id === dir.id && Array.isArray(run.cycles) && Array.isArray(run.events) &&
    Number.isFinite(run.elapsedMs) && run.elapsedMs >= 0, "Invalid overnight checkpoint");
  return run;
}

// An OS-backed SQLite lock is released even on a hard kill. Never guess ownership from a lock-file age or PID.
export function acquire(dir: ArtifactDirectory) {
  const db = new DatabaseSync(dir.sqlite("owner"), { enableForeignKeyConstraints: true, allowExtension: false });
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
