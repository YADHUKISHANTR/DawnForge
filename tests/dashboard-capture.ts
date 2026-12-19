// Optional visual review with saved data only. Never starts a model, run or repair decision.
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "playwright";
import { bytes, capture, folder, optional, repairPattern, runPattern, scanPattern } from "../src/dashboard/artifacts.ts";
import { startDashboard } from "../src/dashboard/server.ts";
import { load } from "../src/overnight/state.ts";

// Compare the public projection against the independent files left by the completed run.
async function checkSavedRun(url: string, id: string) {
  assert(runPattern.test(id));
  const { origin, hash } = new URL(url);
  async function get(route: string) {
    const result = await fetch(`${origin}/api/${route}`, { headers: { "X-DawnForge": hash.slice(1) } });
    assert.equal(result.status, 200, route);
    return result.headers.get("content-type") === "image/png" ? Buffer.from(await result.arrayBuffer()) : result.json();
  }
  const dir = folder(id);
  const summary = optional(dir, "summary.json");
  const run = await get(`runs/${id}`);
  assert.match(run.status, /^completed(-with-errors)?$/);
  for (const key of ["id", "status", "head", "branch", "startedAt", "updatedAt", "elapsedMs", "downtimeMs",
    "completedCycles", "inspectionsCompleted", "uniqueFindings", "recurringFindings", "findings"]) {
    assert.deepEqual(run[key], summary[key], key);
  }
  const saved = load(dir);
  assert.deepEqual(run.events, saved.events.map(e => JSON.parse(JSON.stringify({ time: e.time, cycle: e.cycle,
    event: e.event, reason: e.reason, stage: e.stage, artifact: e.artifact, traceId: e.omega?.traceId ?? e.delegationTraceId,
    workerId: e.workerId }))));
  let count = 0;
  for (const finding of run.findings) {
    for (const [index, ref] of finding.evidence.entries()) {
      const name = basename(dirname(ref.inspection));
      assert(scanPattern.test(name));
      const scan = folder(name);
      const record = optional(scan, "inspection.json").findings.find((f: { id: string }) => f.id === ref.id);
      const path = `evidence/${id}/${finding.key}/${index}`;
      const item = await get(path);
      for (const key of ["detail", "steps", "viewport", "screenshot", "trace"]) assert.deepEqual(item[key], record[key]);
      assert.equal(ref.screenshot, `artifacts/${name}/${item.screenshot}`);
      assert.deepEqual(await get(`${path}/image`), capture(scan, item.screenshot));
      if (item.trace) {
        assert.match(item.trace, /^[\w-]+\.zip$/);
        assert.equal(ref.trace, `artifacts/${name}/${item.trace}`);
        assert.equal((await readFile(join(scan.path(), item.trace))).toString("hex", 0, 4), "504b0304");
      }
      count++;
    }
  }
  for (const candidate of summary.candidates) {
    assert(run.repairs.includes(candidate.directory));
    const job = folder(candidate.directory);
    const review = await get(`repairs/${candidate.directory}`);
    assert.equal(review.digest, candidate.patchSha256);
    assert.equal(review.diff, bytes(job, "candidate.patch").toString("utf8"));
    assert.equal(review.verification.passed, optional(job, "verification.json").passed);
    assert.equal(review.worker, candidate.workerId);
    assert.equal(review.delegationTrace, candidate.traceId);
    console.log(`${candidate.directory}: recorded ${candidate.status}, current ${review.status}`);
  }
  console.log(`${id}: ${run.completedCycles} cycles, ${run.inspectionsCompleted} inspections, ${run.uniqueFindings} unique, ${run.recurringFindings} recurring; checked ${count} observations and ${run.events.length} events`);
  return run;
}

const server = await startDashboard();
const browser = await chromium.launch();
const dir = await mkdtemp(join("artifacts", "dashboard-"));
const errors: string[] = [];
console.log(`Screenshots: ${dir}`);
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", error => errors.push(error.name));
  await page.goto(server.url);
  await page.locator(".metric").first().waitFor();
  const id = process.argv[2] || await page.locator("#runs").inputValue();
  const run = await checkSavedRun(server.url, id);
  const job = process.argv[3];
  assert(!job || repairPattern.test(job), "Expected a saved repair ID");
  if (await page.locator("#runs").inputValue() !== id) {
    await page.locator("#runs").selectOption(id);
    await page.locator("#notice").filter({ hasText: id }).waitFor({ state: "attached" });
  }
  for (const [name, width, height] of [["desktop", 1440, 960], ["tablet", 768, 1024], ["mobile", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const view of ["Overview", "Findings", "Repairs", "Run History", "Morning Report"]) {
      await page.getByRole("navigation").getByRole("button", { name: view }).click();
      if (view === "Overview") {
        assert.equal(await page.locator(".metric strong").nth(1).innerText(), String(run.completedCycles));
        assert.equal(await page.locator(".metric strong").nth(2).innerText(), String(run.uniqueFindings));
      }
      if (view === "Repairs") {
        if (job) await page.getByLabel("Repair job").selectOption(job);
        await page.locator(".details .panel, .empty").first().waitFor();
        await page.waitForFunction(() => [...document.querySelectorAll(".capture")].every(el => !el.textContent?.includes("Loading")));
      }
      if (view === "Findings" || view === "Overview") {
        const count = view === "Findings" ? run.uniqueFindings : Math.min(5, run.uniqueFindings);
        if (count) await page.locator(".thumbnail img").nth(count - 1).waitFor();
        assert.equal(await page.locator(".thumbnail img").count(), count);
      }
      if (view === "Morning Report") {
        assert((await page.locator("article").innerText()).includes(id));
        assert.equal(await page.locator(".timeline li").count(), run.events.length);
        await page.waitForFunction(() => [...document.querySelectorAll(".report-capture")].every(el => !el.textContent?.includes("Loading")));
      }
      await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth));
      const violations = (await new AxeBuilder({ page }).analyze()).violations;
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      console.log(name, view, `overflow ${overflow}px, axe violations ${violations.length}`);
      if (overflow) errors.push(`${name} ${view} overflow: ${overflow}`);
      for (const violation of violations) errors.push(`${name} ${view} ${violation.id}: ${violation.nodes[0].target} ${violation.nodes[0].failureSummary}`);
      await page.screenshot({ path: join(dir, `${name}-${view.toLowerCase().replace(" ", "-")}.png`), fullPage: true });
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}
