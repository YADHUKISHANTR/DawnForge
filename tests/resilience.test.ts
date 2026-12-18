import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { startDemo } from "../demo/site.ts";
import { analyzeRun, checkAnalysis } from "../src/resilience/analysis.ts";
import { readEvidence, savedRun } from "../src/resilience/evidence.ts";
import { inspectResilience } from "../src/resilience/engine.ts";
import { slowMs } from "../src/resilience/faults.ts";

async function scratch(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "dawnforge-resilience-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("the demo rejects foreign origins, invalid input and key conflicts; a replay survives restart", async t => {
  const path = join(await scratch(t), "demo.sqlite");
  const booking = { name: "Demo Guest", seats: 2, intent: randomUUID(), requestKey: randomUUID() };
  let demo = await startDemo(0, path);
  const post = (body: string, origin = new URL(demo.url).origin) => fetch(`${demo.url}api/bookings`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body,
  });
  try {
    assert.equal((await post(JSON.stringify(booking), "null")).status, 403);
    assert.equal((await post("{")).status, 400);
    assert.equal((await post(JSON.stringify({ ...booking, seats: 0 }))).status, 400);
    assert.equal(demo.records().length, 0);
    assert.equal((await post(JSON.stringify(booking))).status, 201);
  } finally { await demo.close(); }
  demo = await startDemo(0, path);
  try {
    assert.equal(demo.records()[0].intent, booking.intent);
    assert.equal((await post(JSON.stringify(booking))).status, 200);
    assert.equal((await post(JSON.stringify({ ...booking, seats: 3 }))).status, 409);
    assert.equal(demo.records().length, 1);
    assert.equal(demo.records()[0].seats, 2);
  } finally { await demo.close(); }
});

test("analysis requires a final answer citing exactly the saved finding IDs", () => {
  const ids = ["F1", "F2", "F3"];
  const check = (text: string) => checkAnalysis(text, ids);
  for (const invalid of ["", "Final Answer:", "Action: inspect_resilience\nAction Input: {}", "Final Answer: F1 F2 F3"]) {
    assert.deepEqual(check(invalid), { code: "malformed_analysis" });
  }
  assert.deepEqual(check("Final Answer: Compare F1–F3"), {
    code: "missing_references", missing: ["F2"], unknownCount: 0,
  });
  assert.deepEqual(check("Final Answer: Compare F1, F2, F3 and F90"), {
    code: "unknown_references", missing: [], unknownCount: 1,
  });
  const text = "Compare F3 with F1 and F2.";
  assert.deepEqual(check(`Final Answer: ${text}`), { analysis: text });
});

test("analysis-only entry rejects unrelated paths and incomplete evidence before contacting Omega", async t => {
  const root = await scratch(t);
  await assert.rejects(savedRun(root, root));
  const dir = await mkdtemp(join(root, "resilience-"));
  await assert.rejects(savedRun(dir, root));
  await assert.rejects(readEvidence(dir));
});

test("real Playwright booking matrix validates UI, transport and independent SQLite records", async t => {
  const root = await scratch(t);
  const { directory, report } = await inspectResilience(root);
  const { pages, findings } = report;
  const saved = JSON.parse(await readFile(join(directory, "inspection.json"), "utf8"));
  assert.deepEqual(saved.findings, findings);
  assert.equal(pages.length, 14);
  assert.equal(new Set(pages.map(p => p.attempts[0].intent)).size, pages.length);
  const db = new DatabaseSync(join(directory, "bookings.sqlite"), { readOnly: true });
  try {
    assert.deepEqual(db.prepare("SELECT * FROM bookings ORDER BY id").all(), pages.flatMap(p => p.records));
  } finally { db.close(); }

  await t.test("healthy clients pass every fault; both clients handle normal, delayed and interrupted requests", () => {
    assert(findings.every(f => f.profile === "defective"));
    assert.deepEqual(findings.map(f => f.kind).sort(), [
      "duplicate-submission", "frozen-loading", "lost-form-data", "recovery-failure",
    ]);
    for (const profile of ["healthy", "defective"]) {
      const cases = pages.filter(p => p.profile === profile);
      assert.equal(new Set(cases.map(p => p.scenario)).size, 7);
      for (const row of cases.filter(p => ["baseline", "interruption", "slow"].includes(p.scenario))) {
        assert.equal(row.records.length, 1);
        const record = row.records[0];
        assert.equal(row.after.confirmation, `Booking #${record.id} · ${record.name} · ${record.seats} places`);
        assert(!row.timedOut && !row.after.busy);
        if (row.scenario === "slow") assert((row.attempts[0].heldMs ?? 0) >= slowMs - 1);
        if (row.scenario === "interruption") {
          assert(row.attempts[0].failure && !row.attempts[0].upstreamStatus);
          assert.equal(row.attempts[1].status, 201);
        }
      }
    }
  });

  await t.test("the first POST really committed before the response was dropped; only the changed key duplicates it", () => {
    for (const row of pages.filter(p => p.scenario === "lost-response")) {
      const [first, retry] = row.attempts;
      assert.equal(first.upstreamStatus, 201);
      assert.equal(first.committedBeforeDrop, row.records[0].id);
      assert(first.failure && !first.status);
      assert.equal(first.intent, retry.intent);
      assert.equal(first.requestKey === retry.requestKey, row.profile === "healthy");
      assert.equal(retry.status, row.profile === "healthy" ? 200 : 201);
      assert.equal(row.records.length, row.profile === "healthy" ? 1 : 2);
      assert(row.records.every(record => record.intent === first.intent));
      assert(row.after.confirmation.includes(`#${row.records.at(-1)!.id} `));
    }
  });

  await t.test("reconnect, HTTP 500 and exhausted retries distinguish failure handling from the injected fault", () => {
    for (const row of pages) {
      const healthy = row.profile === "healthy";
      if (row.scenario === "offline") {
        assert(row.offlineAt && row.onlineAt && row.reconnected);
        assert.match(row.attempts[0].failure!, /INTERNET_DISCONNECTED/);
        assert.equal(row.records.length, healthy ? 1 : 0);
        assert.equal(row.timedOut, !healthy);
      }
      if (row.scenario === "http-500") {
        assert.equal(row.attempts[0].status, 500);
        assert.equal(row.records.length, 0);
        assert.equal(row.before.name === row.after.name, healthy);
        assert.equal(row.before.seats === row.after.seats, healthy);
      }
      if (row.scenario === "failed-request") {
        assert.equal(row.attempts.length, 2);
        assert(row.attempts.every(a => a.failure && a.finishedAt));
        assert.equal(row.records.length, 0);
        assert.equal(row.after.busy, !healthy);
        assert.equal(row.after.disabled, !healthy);
        assert.equal(row.timedOut, !healthy);
      }
    }
  });

  await t.test("analysis retries only saved evidence, reports exhaustion and preserves findings on transport failure", async () => {
    const path = join(directory, "inspection.json");
    assert.equal(await savedRun(path, root), directory);
    const original = await readFile(path);
    const { observation, ids } = await readEvidence(directory);
    assert.equal(JSON.parse(observation).cases.length, pages.length);
    assert.deepEqual(ids, findings.map(f => f.id));
    assert(!observation.includes(pages[0].attempts[0].requestKey));
    const status = async () => JSON.parse(await readFile(join(directory, "analysis-status.json"), "utf8"));
    const invalid = ["unparsed private-marker", "Final Answer: Only F1 private-marker", "Final Answer: Only F2"];
    let calls = 0;
    const success = await analyzeRun(directory, undefined, async evidence => {
      assert.equal(evidence, observation);
      assert.equal((await status()).analysis, "pending");
      return { traceId: "", content: invalid[calls++] };
    });
    assert(!success);
    assert.equal(calls, 3);
    const exhausted = await status();
    assert.equal(exhausted.inspection, "completed");
    assert.equal(exhausted.analysis, "failed");
    assert.equal(exhausted.exhausted, true);
    assert.equal(exhausted.failures[0].code, "malformed_analysis");
    assert.equal(exhausted.failures[1].code, "missing_references");
    assert.deepEqual(exhausted.failures[1].missing, ids.slice(1));
    assert(!JSON.stringify(exhausted).includes("private-marker"));
    await assert.rejects(readFile(join(directory, "analysis.json")), { code: "ENOENT" });

    const resumed = await analyzeRun(directory, undefined, async evidence => {
      assert.equal(evidence, observation);
      calls++;
      throw new Error("ECONNRESET private-marker");
    });
    assert(!resumed);
    assert.equal(calls, 4);
    const failed = await status();
    assert.equal(failed.failures[0].code, "transport_error");
    assert.equal(failed.exhausted, false);
    assert(!JSON.stringify(failed).includes("private-marker"));
    assert.deepEqual(await readFile(path), original);
    await assert.rejects(readFile(join(directory, "analysis.json")), { code: "ENOENT" });
  });

  await t.test("every case has real PNGs, a Playwright archive and traceable finding metadata", async () => {
    for (const row of pages) {
      for (const png of [row.beforeScreenshot, row.screenshot]) {
        const data = await readFile(join(directory, png));
        assert.equal(data.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      }
      const zip = await readFile(join(directory, row.trace));
      assert.equal(zip.readUInt32LE(), 0x04034b50);
      assert(zip.includes(Buffer.from("trace.network")));
    }
    for (const issue of findings) {
      assert(issue.expected && issue.actual && issue.steps.length >= 3 && issue.severity && issue.selector);
      assert(Number.isFinite(Date.parse(issue.timestamp)));
      assert(pages.some(p => p.trace === issue.trace && p.screenshot === issue.screenshot && p.url === issue.url));
    }
  });
});
