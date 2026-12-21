import { hash } from "node:crypto";
import type { ArtifactDirectory } from "../artifact-paths.ts";
import { isDuplicate, isOverflow, type BookingReport, type UiReport } from "../repair/evidence.ts";
import type { GameFinding } from "../game/engine.ts";
import { atomic, checkpoint, engines, isScan, stages, type Occurrence, type Run, type Stage } from "./state.ts";

const priority = { critical: 0, serious: 1, moderate: 2, minor: 3 };

// Per-page IDs, host ports, screenshots, request keys and SQLite IDs change on every inspection.
// Keep viewport-specific evidence without counting every viewport as a different root issue.
export function observation(f: UiReport["findings"][number] | BookingReport["findings"][number]): Occurrence {
  const page = new URL(f.url).pathname;
  const { kind, severity, selector, id, screenshot } = f;
  const booking = "profile" in f;
  const rule = booking ? undefined : f.rule;
  const scenario = booking ? f.scenario : undefined;
  const profile = booking ? f.profile : undefined;
  const identity = [page, kind, selector, rule, scenario, profile,
    kind === "runtime" ? f.detail.split("\n")[0].replaceAll(/127\.0\.0\.1:\d+/g, "127.0.0.1") : undefined];
  const target = booking ? isDuplicate(f) && "duplicate" : isOverflow(f) && "overflow";
  return { key: hash("sha256", JSON.stringify(identity)), kind, severity, page, selector, rule, scenario, profile,
    viewport: f.viewport.name, id, screenshot, trace: booking ? f.trace : undefined, target: target || undefined };
}

export function gameObservation(f: GameFinding): Occurrence {
  return { key: hash("sha256", `beacon:${f.kind}`), kind: f.kind, severity: f.severity, id: f.id,
    viewport: f.viewport.name, page: "/beacon/", selector: null, screenshot: f.screenshot,
    target: f.kind === "game-score" ? "beacon" : undefined };
}

export function findings(run: Run) {
  type Evidence = { cycle: number; inspection: string; screenshot: string; trace?: string; id: string; viewport: string };
  const unique = new Map<string, { key: string; kind: string; severity: Occurrence["severity"]; page: string;
    selector: string | null; rule?: string; scenario?: string; profile?: string; cycles: number; evidence: Evidence[] }>();
  for (const cycle of run.cycles) {
    for (const stage of cycle.stages) {
      if (stage.status !== "completed") continue;
      for (const f of stage.observations ?? []) {
        const { key, kind, severity, page, selector, rule, scenario, profile, id, viewport } = f;
        const item = unique.get(key) ?? { key, kind, severity, page, selector, rule, scenario, profile, cycles: 0, evidence: [] };
        if (priority[severity] < priority[item.severity]) item.severity = severity;
        if (item.evidence.at(-1)?.cycle !== cycle.number) item.cycles++;
        const base = `artifacts/${stage.artifact}/`;
        item.evidence.push({ cycle: cycle.number, id, viewport, inspection: base + "inspection.json",
          screenshot: base + f.screenshot, trace: f.trace && base + f.trace });
        unique.set(key, item);
      }
    }
  }
  return [...unique.values()].sort((a, b) => priority[a.severity] - priority[b.severity] || a.key.localeCompare(b.key, "en"));
}

export function summary(run: Run) {
  const ranked = findings(run);
  const all = stages(run);
  const candidates = all.flatMap(s => s.candidate ? [{ ...s.candidate, patch: `artifacts/${s.candidate.directory}/candidate.patch`,
    verification: `artifacts/${s.candidate.directory}/verification.json` }] : []);
  const inspections = all.filter(s => isScan(s.kind) && s.status === "completed");
  return {
    id: run.id, head: run.head, branch: run.branch, status: run.status, options: run.options,
    startedAt: run.startedAt, updatedAt: run.updatedAt, elapsedMs: run.elapsedMs,
    downtimeMs: Math.max(0, Date.parse(run.updatedAt) - Date.parse(run.startedAt) - run.elapsedMs),
    reservedRequests: run.reservedRequests, cooldownUntilMs: run.cooldownUntilMs,
    completedCycles: run.cycles.filter(c => c.finishedAt && engines(run.options).every(engine => c.stages.some(s => s.kind === engine && s.status === "completed"))).length,
    inspectionsCompleted: inspections.length, uniqueFindings: ranked.length, recurringFindings: ranked.filter(f => f.cycles > 1).length,
    findings: ranked, candidates, pendingApprovals: candidates.filter(c => c.status === "pending"),
    ...(run.options.sonar && { sonar: all.filter(s => s.kind === "sonar").map(s => ({ status: s.status,
      artifact: s.artifact, reportHash: s.reportHash, reason: s.reason, inspection: s.sonar && { ...s.sonar, issues: s.sonar.issues.slice(0, 5) } })) }),
    failures: run.events.filter(e => e.event.endsWith("failed")), recoveries: run.events.filter(e => e.event.endsWith("recovered")),
    cycles: run.cycles.map(c => ({ ...c, stages: c.stages.map(({ observations, sonar: _sonar, ...s }) => ({ ...s, findings: observations?.length })) })),
  };
}

export function publish(dir: ArtifactDirectory, run: Run) {
  atomic(dir, "events.jsonl", run.events.map(e => JSON.stringify(e) + "\n").join(""));
  atomic(dir, "summary.json", JSON.stringify(summary(run), null, 2) + "\n");
}

export function record(dir: ArtifactDirectory, run: Run, event: string, stage?: Stage, reason?: string) {
  const entry = { time: run.updatedAt, elapsedMs: run.elapsedMs, cycle: run.cycles.length,
    event, stage: stage?.kind, artifact: stage?.artifact, reason, omega: stage?.omega,
    workerId: stage?.candidate?.workerId, delegationTraceId: stage?.candidate?.traceId };
  run.events.push(entry);
  checkpoint(dir, run);
  publish(dir, run);
  console.log(JSON.stringify(entry));
}
