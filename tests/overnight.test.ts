import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { startDemo } from "../demo/site.ts";
import { inspectSite } from "../src/engine.ts";
import { parseOptions } from "../src/overnight/options.ts";
import { findings, observation, record, summary } from "../src/overnight/report.ts";
import { nextStage, operate, reserve, settle, validateQueue } from "../src/overnight/runner.ts";
import { acquire, atomic, checkpoint, createRun, directory, load, now, type Cycle, type Stage } from "../src/overnight/state.ts";
import { git } from "../src/repair/worktree.ts";

async function scratch(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "dawnforge-overnight-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = createRun(parseOptions(true, ["--max-model-requests", "0"]), git(".", "rev-parse", "HEAD").trim(),
    git(".", "rev-parse", "--abbrev-ref", "HEAD").trim(), root);
  const run = load(dir);
  const cycle: Cycle = { number: 1, startedAt: now(), startedMs: 0, stages: [] };
  run.cycles.push(cycle);
  return { root, dir, run, cycle };
}

test("six-hour defaults, bounded options and local run IDs", () => {
  assert.equal(parseOptions(false, []).durationMs, 6 * 60 * 60 * 1000);
  assert.equal(parseOptions(true, ["--interval", "45s"]).intervalMs, 45_000);
  for (const args of [["--duration", "0m"], ["--duration", "25h"], ["--interval", "1s"], ["--interval"],
    ["--max-repairs", "3"], ["--max-model-requests", "-1"], ["--apply"], ["--duration", "1s", "--duration", "2s"]]) {
    assert.throws(() => parseOptions(true, args));
  }
  assert.throws(() => directory("../overnight-abcdef"), /run ID/);
});

test("a checkpoint survives a torn temp file, and the same run cannot have two writers", async t => {
  const { dir, run } = await scratch(t);
  const release = acquire(dir);
  assert(release);
  try {
    checkpoint(dir, run);
    await writeFile(join(dir.path(), "checkpoint.json.interrupted.tmp"), "{");
    assert.deepEqual(load(dir), run);
    await assert.rejects(operate(dir, new AbortController().signal), /Another worker/);
    assert.deepEqual(load(dir), run);
  } finally { release(); }
  const next = acquire(dir);
  assert(next);
  next();
});

test("overnight state rejects unsafe identifiers, linked files and redirected directories", async t => {
  const { root, dir, run } = await scratch(t);
  const outside = await mkdir(join(root, "outside"), { recursive: true });
  assert(outside);
  const path = dir.path();
  const checkpointFile = join(path, "checkpoint.json");
  for (const bad of ["../outside", "..\\outside", "/tmp/overnight-abcdef", "C:\\outside", "C:outside",
    "\\\\server\\share\\overnight-abcdef", "\\\\?\\C:\\outside", "%2e%2e%2foutside", "%252e%252e", "overnight-abcdef.",
    "overnight-abcdef:stream", "overnight-abcdef ", "overnight-abcdef\n", "file:owner.sqlite?mode=memory&cache=shared"]) {
    assert.throws(() => directory(bad), /run ID/, bad);
    assert.throws(() => atomic(dir, bad, "not written"), /state file/, bad);
  }
  assert.throws(() => atomic(dir, "outside.json", "not written"), /state file/);
  assert.deepEqual(load(dir), { ...run, cycles: [] });

  const outsideFile = join(outside, "protected.json");
  const originalBytes = await readFile(checkpointFile);
  await writeFile(outsideFile, originalBytes);
  await rm(checkpointFile);
  await link(outsideFile, checkpointFile);
  assert.throws(() => load(dir), /unsafe artifact file/);
  await rm(checkpointFile);
  checkpoint(dir, run);
  for (const name of ["owner.sqlite", "owner.sqlite-journal", "owner.sqlite-wal", "owner.sqlite-shm"]) {
    const lock = join(path, name);
    await link(outsideFile, lock);
    assert.throws(() => acquire(dir), /unsafe artifact file/, name);
    await rm(lock);
  }
  acquire(dir)?.();
  assert.deepEqual(await readFile(outsideFile), originalBytes);

  const saved = `${path}-saved`;
  await rename(path, saved);
  try {
    await symlink(outside, path, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => load(dir), /unsafe artifact directory/);
    assert.throws(() => acquire(dir), /unsafe artifact directory/);
    assert.throws(() => checkpoint(dir, run), /unsafe artifact directory/);
    assert.deepEqual(await readdir(outside), ["protected.json"]);
  } finally {
    await rm(path, { force: true });
    await rename(saved, path);
  }
  assert.deepEqual(load(dir), run);
});

test("an interrupted browser stage adopts complete real evidence; IDs, ports and viewports do not duplicate issues", async t => {
  const { root, dir, run, cycle } = await scratch(t);
  const demo = await startDemo();
  const scan = await inspectSite(demo.url, root).finally(demo.close);
  const stage = nextStage(run, cycle, "ui");
  cycle.stages.push(stage);
  const attempt = randomUUID();
  stage.attempts.push(attempt);
  atomic(dir, `${attempt}.json`, JSON.stringify({ artifact: basename(scan.directory) }));
  checkpoint(dir, run);
  const restored = load(dir);
  const recovered = restored.cycles[0].stages[0];
  assert(await settle(dir, restored, recovered, (event, s) => record(dir, restored, event, s), true));
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.attempts.length, 1);
  assert.equal(restored.events.at(-1)?.event, "stage.recovered");
  assert.equal(findings(restored).length, 5);
  assert.equal(summary(restored).recurringFindings, 0);
  const repeated = structuredClone(recovered);
  repeated.observations = scan.report.findings.map(f => observation({ ...f,
    id: `different-${f.id}`, url: `http://127.0.0.1:1${new URL(f.url).pathname}` }));
  restored.cycles.push({ ...cycle, number: 2, stages: [repeated] });
  const report = summary(restored);
  assert.equal(report.uniqueFindings, 5);
  assert.equal(report.recurringFindings, 5);
  assert.equal(report.findings[0].severity, "critical");
  assert.equal(report.findings.find(f => f.kind === "clipped-text")?.evidence.length, 6);
  assert.equal((await readdir(root)).filter(name => name.startsWith("run-")).length, 1);
});

test("provider failures back off; incomplete inspections have one recovery retry and never become findings", async t => {
  const { dir, run, cycle } = await scratch(t);
  const stage = nextStage(run, cycle, "resilience");
  cycle.stages.push(stage);
  stage.attempts.push(randomUUID());
  const log = (event: string, s?: Stage, reason?: string) => record(dir, run, event, s, reason);
  assert.equal(await settle(dir, run, stage, log, true), false);
  const retry = randomUUID();
  stage.attempts.push(retry);
  atomic(dir, `${retry}.json`, JSON.stringify({ modelFailure: "provider quota or rate limit", failure: "inspection failed" }));
  assert(await settle(dir, run, stage, log, true));
  assert.equal(stage.status, "failed");
  assert.equal(summary(run).inspectionsCompleted, 0);
  assert.equal(summary(run).failures.length, 2);
  const other = nextStage(run, cycle, "ui");
  reserve(run, other);
  assert.equal(other.reason, "provider cooldown");
  assert.equal(other.useModel, false);
  assert.equal(nextStage(run, cycle, "duplicate").reason, "no verified target");
});

test("model reservations persist and an interrupted repair cannot be delegated again", async t => {
  const { dir, run, cycle } = await scratch(t);
  run.options.maxModelRequests = 16;
  const stage: Stage = { kind: "duplicate", status: "running", startedAt: now(), attempts: [randomUUID()], useModel: false };
  cycle.stages.push(stage);
  reserve(run, stage);
  assert(stage.useModel);
  checkpoint(dir, run);
  assert.equal(load(dir).reservedRequests, 16);
  const next = nextStage(run, cycle, "ui");
  reserve(run, next);
  assert.equal(next.reason, "model request limit");
  assert(await settle(dir, run, stage, () => {}, true));
  assert.equal(stage.status, "failed");
  assert.equal(stage.attempts.length, 1);
});

test("pending approval survives persistence, blocks duplicate work and is rejected if its artifact disappears", async t => {
  const { dir, run, cycle } = await scratch(t);
  // Queue metadata fixture only. No model output, verification receipt or patch is created.
  const stage: Stage = { kind: "overflow", status: "completed", startedAt: now(), attempts: [randomUUID()], useModel: true,
    candidate: { directory: "repair-overflow-absent", target: "overflow", status: "pending", patchSha256: "0".repeat(64),
      planTraceId: "", traceId: "", callId: "", workerId: "", sessionId: "" } };
  cycle.stages.push(stage);
  checkpoint(dir, run);
  const saved = load(dir);
  assert.equal(summary(saved).pendingApprovals.length, 1);
  const ui = nextStage(saved, cycle, "ui");
  ui.status = "completed";
  ui.observations = [{ key: "distance", target: "overflow", kind: "overflow", page: "/walks", selector: "#distance",
    severity: "moderate", id: "F1", viewport: "mobile", screenshot: "walk.png" }];
  const later = { ...cycle, number: 2, stages: [ui] };
  assert.match(nextStage(saved, later, "overflow").reason!, /already attempted/);
  const failed = structuredClone(saved);
  const prior = failed.cycles[0].stages[0];
  delete prior.candidate;
  prior.status = "failed";
  failed.options.maxRepairs = 2;
  assert.match(nextStage(failed, later, "overflow").reason!, /already attempted/);
  prior.planningFailed = true;
  assert.equal(nextStage(failed, later, "overflow").reason, undefined);
  failed.options.maxRepairs = 1;
  assert.equal(nextStage(failed, later, "overflow").reason, "repair limit");
  await validateQueue(saved, () => {});
  assert.equal(summary(saved).pendingApprovals.length, 0);
  assert.equal(summary(saved).candidates[0].status, "rejected");
});

test("completed checkpoints are idempotent and downtime is not credited as operating time", async t => {
  const { dir, run, cycle } = await scratch(t);
  run.status = "running";
  run.startedAt = new Date(Date.now() - 60_000).toISOString();
  run.elapsedMs = 1000;
  run.options.durationMs = 1000;
  cycle.finishedAt = now();
  record(dir, run, "cycle.failed");
  const signal = new AbortController().signal;
  const resumed = await operate(dir, signal);
  assert.equal(resumed.status, "completed-with-errors");
  assert.equal(resumed.cycles.length, 1);
  assert.equal(summary(resumed).recoveries.length, 1);
  assert(summary(resumed).downtimeMs >= 58_000);
  const before = await readFile(join(dir.path(), "checkpoint.json"));
  await operate(dir, signal);
  assert.deepEqual(await readFile(join(dir.path(), "checkpoint.json")), before);
});
