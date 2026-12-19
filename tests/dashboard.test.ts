import assert from "node:assert/strict";
import { appendFile, link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { startDemo } from "../demo/site.ts";
import { inspectSite } from "../src/engine.ts";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium, type Browser, type Page } from "playwright";
import { startDashboard } from "../src/dashboard/server.ts";
import { bytes, capture, folder, optional } from "../src/dashboard/artifacts.ts";
import { parseOptions } from "../src/overnight/options.ts";
import { checkpoint, createRun, directory, load } from "../src/overnight/state.ts";
import { verifyCandidate } from "../src/repair/verify.ts";
import { loadFinding } from "../src/repair/evidence.ts";
import { receiptHashes } from "../src/repair/candidate.ts";
import { git, prepare, save } from "../src/repair/worktree.ts";
import { reviewCandidate } from "../src/repair/apply.ts";


// Each dashboard points at a throwaway clone. Node's test runner isolates this file in its own process.
async function setup(t: TestContext) {
  const original = process.cwd();
  const root = await realpath(await mkdtemp(join(tmpdir(), "dawnforge-dashboard-")));
  let server: Awaited<ReturnType<typeof startDashboard>>;
  let browser: Browser | undefined;
  async function openPage() {
    browser = await chromium.launch();
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(server.url);
    return page;
  }
  t.after(async () => {
    // Chromium inherits the clone as its working directory. Release it before deleting the clone on Windows.
    await browser?.close();
    await server?.close();
    process.chdir(original);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  git(".", "clone", "--quiet", "--local", "--no-hardlinks", ".", root);
  process.chdir(root);
  server = await startDashboard();
  async function restart() {
    await server.close();
    server = await startDashboard();
    return server.url;
  }
  const request = (path: string, data?: object, extra = {}) => {
    const { origin, hash } = new URL(server.url);
    return fetch(`${origin}/api/${path}`, {
      headers: { "X-DawnForge": hash.slice(1), Origin: origin, "Content-Type": "application/json", ...extra },
      method: data ? "POST" : "GET", body: data && JSON.stringify(data),
    });
  };
  const get = async (path: string) => {
    const result = await request(path);
    assert.equal(result.status, 200);
    return result.json();
  };
  return { root, openPage, origin: new URL(server.url).origin, get, request, restart };
}

const local = { mode: "local", duration: "1s", interval: "30s", confirmed: true };

test("loopback API protects empty data, refuses foreign and malformed actions, and detects inactive workers", async t => {
  const { get, request, origin } = await setup(t);
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  assert.deepEqual(await get("runs"), []);
  assert.equal((await fetch(`${origin}/api/runs`)).status, 403);
  assert.equal((await request("start", local, { Origin: "https://foreign.invalid" })).status, 403);
  assert.equal((await request("start", local, { "X-DawnForge": "" })).status, 403);
  for (const invalid of [{ ...local, command: "invalid" }, { ...local, confirmed: false }, { ...local, interval: "1s" }]) {
    assert.equal((await request("start", invalid)).status, 400);
  }
  assert.deepEqual(await get("runs"), []);
  const dir = createRun(parseOptions(true, []), "not-current", "other");
  const run = load(dir);
  assert.equal((await get("runs"))[0].status, "pending");
  run.status = "running";
  run.events.push({ event: "run.started", time: run.startedAt, elapsedMs: 0, cycle: 0 });
  checkpoint(dir, run);
  assert.equal((await get("runs"))[0].status, "interrupted");
  assert.equal((await request("resume", { id: dir.id, confirmed: true })).status, 409);
  run.status = "completed-with-errors";
  checkpoint(dir, run);
  assert.equal((await get("runs"))[0].status, "completed-with-errors");
  await writeFile(join(dir.path(), "checkpoint.json"), "{");
  assert.equal((await get("runs"))[0].status, "failed");
});

test("dashboard artifact lookup rejects unsafe names and linked directories", async t => {
  const { root, request, get } = await setup(t);
  const run = createRun(parseOptions(true, []), "fixture", "fixture");
  const id = run.id!;
  const evidence = await mkdir(join(root, "artifacts", "run-Ab1234"), { recursive: true });
  assert(evidence);
  const scan = folder("run-Ab1234");
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  await writeFile(join(evidence, "0-mobile.png"), png);
  await writeFile(join(evidence, "inspection.json"), "{}");
  assert.deepEqual(capture(scan, "0-mobile.png"), png);
  assert.deepEqual(optional(scan, "inspection.json"), {});
  assert.equal(optional(scan, "summary.json"), undefined);
  assert.equal((await get(`runs/${id}`)).id, id);

  for (const bad of ["../outside", "..\\outside", "%2e%2e%2foutside", "%252e%252e%255coutside", "/outside", "C:\\outside",
    "C:outside", "\\\\server\\share", "\\\\?\\C:\\outside", `${id}.`, `${id} `, `${id}\n`, `${id}:stream`, "file:owner.sqlite?mode=memory"]) {
    assert.throws(() => folder(bad), /artifact ID/, bad);
    assert.equal((await request("resume", { id: bad, confirmed: true })).status, 400, bad);
  }
  for (const bad of ["../inspection.json", "..\\inspection.json", "%2e%2e%2finspection.json", "/inspection.json",
    "C:inspection.json", "\\\\server\\share\\inspection.json", "inspection.json:stream", "inspection.json.", "inspection.json\n", "other.json"]) {
    assert.throws(() => optional(scan, bad), /artifact filename/, bad);
    assert.throws(() => bytes(scan, bad), /artifact filename/, bad);
  }
  for (const bad of ["../0-mobile.png", "..\\0-mobile.png", "%2e%2e%2f0-mobile.png", "/0-mobile.png", "C:0-mobile.png",
    "0-mobile.png:stream", "0-mobile.png ", "0-mobile.png\n", "CON.png"]) {
    assert.throws(() => capture(scan, bad), /screenshot filename/, bad);
  }
  const external = join(root, "outside");
  await mkdir(external);
  const redirect = join(root, "artifacts", "overnight-Zz0000");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(external, redirect, linkType);
  assert.equal((await request("runs/overnight-Zz0000")).status, 400);
  assert.equal((await request("resume", { id: "overnight-Zz0000", confirmed: true })).status, 400);
  const saved = `${evidence}-saved`;
  await rename(evidence, saved);
  await symlink(external, evidence, linkType);
  assert.throws(() => capture(scan, "0-mobile.png"), /unsafe artifact directory/);
  assert.throws(() => optional(scan, "inspection.json"), /unsafe artifact directory/);
});

async function accessible(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  assert.deepEqual(results.violations.map(v => [v.id, v.nodes[0]?.target]), []);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
}

test("real local run, duplicate protection, evidence access, keyboard filters and self-contained report", async t => {
  const { get, request, openPage, restart, root } = await setup(t);
  const page = await openPage();
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.getByText("No readable runs yet").waitFor();
  const start = page.getByRole("button", { name: "New run" });
  await start.focus();
  await page.keyboard.press("Enter");
  const launch = page.getByRole("button", { name: "Start run" });
  assert(await launch.isDisabled());
  assert.match(await page.locator("dialog").innerText(), /model quota/);
  await accessible(page);
  await page.getByLabel("Mode", { exact: true }).selectOption("local");
  await page.getByLabel("Duration", { exact: true }).fill("1s");
  await page.getByRole("checkbox").check();
  await launch.click();
  await page.locator("#state .running").waitFor();
  const id = await page.locator("#runs").inputValue();
  assert.equal((await request("start", local)).status, 409);
  assert.equal((await request("resume", { id, confirmed: true })).status, 409);
  // Graceful shutdown pauses the actual worker at a stage boundary; resume from disk, not a mock.
  const next = await restart();
  assert.equal((await get(`runs/${id}`)).status, "interrupted");
  await page.goto(next);
  await page.getByRole("button", { name: "Resume run" }).click();
  assert.match(await page.locator("dialog").innerText(), /No model calls/);
  await page.getByRole("checkbox").check();
  await page.getByRole("dialog").getByRole("button", { name: "Resume run" }).click();
  await page.locator("#state .completed").waitFor({ timeout: 150_000 });
  const data = await get(`runs/${id}`);
  assert.equal(data.inspectionsCompleted, 2);
  assert.equal(data.uniqueFindings, 9);
  const persisted = JSON.parse(await readFile(join(directory(id).path(), "summary.json"), "utf8"));
  assert.deepEqual(data.findings, persisted.findings);
  assert.equal(data.elapsedMs, persisted.elapsedMs);
  assert.equal(persisted.recoveries[0].event, "run.recovered");
  assert.equal(persisted.reservedRequests, 0);
  assert.equal((await request("resume", { id, confirmed: true })).status, 409);
  assert.equal(data.maxModelRequests, 0);
  const historyRoute = "**/api/runs";
  await page.route(historyRoute, route => route.fulfill({ status: 503, json: { error: "Run history temporarily unavailable." } }));
  await page.getByRole("combobox", { name: "Run", exact: true }).dispatchEvent("change");
  const warning = page.getByText("Run history temporarily unavailable.");
  await warning.waitFor();
  await page.unroute(historyRoute);
  await page.getByRole("button", { name: "Refresh data" }).click();
  await warning.waitFor({ state: "hidden" });
  const issue = data.findings[0];
  const evidence = `evidence/${id}/${issue.key}/0`;
  const item = await get(evidence);
  assert(item.steps.length > 1);
  assert.equal((await request(`${evidence}/image`)).headers.get("content-type"), "image/png");
  for (const invalid of [`${evidence}/%2e%2e%2f.env`, `${evidence}/inspection.json`, `runs/${id}%5c..`, "repairs/..%2F.env"]) {
    assert.equal((await request(invalid)).status, 404);
  }
  const ref = issue.evidence[0];
  const image = await readFile(ref.screenshot);
  assert.deepEqual(Buffer.from(await (await request(`${evidence}/image`)).arrayBuffer()), image);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.getByRole("combobox", { name: "Run", exact: true }).inputValue(), id);
  await accessible(page);
  await page.getByRole("button", { name: /Critical/ }).filter({ has: page.locator(".swatch") }).click();
  assert.equal(await page.getByLabel("Severity").inputValue(), "critical");
  const search = page.getByRole("searchbox");
  await search.fill("no such finding");
  await page.getByText("No matching findings").waitFor();
  await search.fill(issue.selector);
  const finding = page.locator(".issue").first();
  const dialog = page.getByRole("dialog");
  const evidenceRoute = `**/api/${evidence}`;
  await page.route(evidenceRoute, route => route.abort());
  await finding.focus();
  await page.keyboard.press("Enter");
  await dialog.getByText("Evidence is unavailable or no longer matches the inspection.").waitFor();
  await page.unroute(evidenceRoute);
  await page.keyboard.press("Escape");
  await finding.focus();
  await page.keyboard.press("Enter");
  await dialog.locator(".capture img").waitFor();
  assert((await dialog.innerText()).includes(item.detail));
  assert((await dialog.innerText()).includes(ref.trace));
  assert.equal(await dialog.locator("li").count(), item.steps.length);
  await accessible(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Morning Report" }).click();
  const article = page.locator("article");
  await article.locator(".report-capture img").nth(1).waitFor();
  const report = await article.innerText();
  assert.match(report, /2 completed inspections across 1 completed cycle/);
  assert.match(report, /Preserve the request key/);
  assert(!report.includes(ref.screenshot) && !report.includes("Run resumed"));
  for (const name of [/Evidence index/, /Execution timeline ·/]) {
    const section = article.locator("summary").filter({ hasText: name });
    await section.focus();
    await page.keyboard.press("Enter");
  }
  const expanded = await article.innerText();
  assert(expanded.includes(ref.screenshot) && expanded.includes(ref.inspection) && expanded.includes(ref.trace) && expanded.includes("Run resumed"));
  await accessible(page);
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download HTML" }).click();
  const file = await pending;
  assert.equal(file.suggestedFilename(), `dawnforge-${id}.html`);
  const exported = join(root, file.suggestedFilename());
  await file.saveAs(exported);
  const html = await readFile(exported, "utf8");
  assert(!html.includes(new URL(next).hash.slice(1)));
  assert.doesNotMatch(html, /<script|<link|<iframe|<object|<form/i);
  assert.match(html, /default-src 'none'; img-src data:/);
  const external = [] as string[];
  page.context().on("request", request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
  await page.context().setOffline(true);
  // Use a file navigation to test the exported document's own CSP and stylesheet.
  await page.goto(pathToFileURL(exported).href);
  assert.equal(await article.innerText(), report);
  const images = await article.locator("img").evaluateAll(async elements => Promise.all(elements.map(async el => {
    const img = el as HTMLImageElement;
    await img.decode();
    return img.src;
  })));
  assert.equal(images.length, 2);
  assert.equal(images[0], `data:image/png;base64,${image.toString("base64")}`);
  assert(images.every(src => src.startsWith("data:image/png;base64,")));
  assert.deepEqual(external, []);
  assert.equal(await article.locator(".report-capture img").first().evaluate(el => getComputedStyle(el).objectFit), "contain");
  await accessible(page);
  await page.emulateMedia({ media: "print" });
  await accessible(page);

  // Files no longer matching the inspected report, or linked outside it, must fail closed.
  await rename(ref.screenshot, `${ref.screenshot}.saved`);
  await link(`${ref.screenshot}.saved`, ref.screenshot);
  assert.equal((await request(`${evidence}/image`)).status, 400);
  const inspectionBytes = await readFile(ref.inspection);
  await appendFile(ref.inspection, " ");
  assert.equal((await request(evidence)).status, 400);
  await page.context().setOffline(false);
  await page.emulateMedia({ media: "screen" });
  await page.goto(next);
  await page.getByRole("button", { name: "Morning Report" }).click();
  const missing = page.getByText("Screenshot unavailable or too large; see the evidence index.");
  await missing.waitFor();

  // Reuse this real local resilience run. The verifier measures the disposable candidate against a new SQLite database.
  await writeFile(ref.inspection, inspectionBytes);
  await rm(ref.screenshot);
  await rename(`${ref.screenshot}.saved`, ref.screenshot);
  const source = await loadFinding("duplicate", folder(basename(dirname(ref.inspection))).path());
  const job = await prepare("duplicate", root);
  const filePath = join(job.tree, job.file);
  const script = await readFile(filePath, "utf8");
  const retry = "defective ? { ...booking, requestKey: crypto.randomUUID() } : booking";
  assert(script.includes(retry));
  await writeFile(filePath, script.replace(retry, "booking"));
  await save(job.directory, "source.json", { job, source, startedAt: new Date().toISOString() });
  const verified = await verifyCandidate(job, source);
  const idOfJob = basename(job.directory);
  const repair = await get(`repairs/${idOfJob}`);
  assert.equal(repair.verification.passed, true);
  assert.equal(repair.status, "incomplete");
  const results = (side: "before" | "after") => repair.comparison[side].bookings.map((r: { profile: string; records: number; status: number; attempts: number; sameKey: boolean }) =>
    [r.profile, r.records, r.status, r.attempts, r.sameKey]);
  assert.deepEqual(results("before"), [["healthy", 1, 200, 2, true], ["defective", 2, 201, 2, false]]);
  assert.deepEqual(results("after"), [["healthy", 1, 200, 2, true], ["defective", 1, 200, 2, true]]);
  const database = join(job.directory, verified.observations.run, "bookings.sqlite");
  await rename(database, `${database}.missing`);
  const partial = await get(`repairs/${idOfJob}`);
  assert.equal(partial.comparison.after, undefined);
  assert.deepEqual(partial.comparison.before, repair.comparison.before);
  assert.deepEqual(pageErrors, []);
  assert.equal(git(root, "status", "--porcelain", "--", "demo"), "");
});

test("disposable overflow fixture: stale, reject and explicitly approve after real browser verification", async t => {
  const { root, openPage, request, get } = await setup(t);
  assert.deepEqual(await get("repairs"), []);
  const demo = await startDemo();
  const scan = await inspectSite(demo.url, join(root, "artifacts")).finally(demo.close);
  const source = await loadFinding("overflow", scan.directory, root);
  async function replay() {
    const job = await prepare("overflow", root);
    const startedAt = new Date().toISOString();
    await save(job.directory, "source.json", { job, source, startedAt });
    const cssPath = join(job.tree, job.file);
    const css = await readFile(cssPath, "utf8");
    assert(css.includes("width: 540px; max-width: none;"));
    await writeFile(cssPath, css.replace("width: 540px; max-width: none;", "width: 100%;"));
    const verified = await verifyCandidate(job, source);
    const plan = { traceId: "TEST-FIXTURE-plan", file: job.file, finding: source.finding.id, rationale: "Test fixture; no provider was invoked." };
    const worker = { id: "TEST-FIXTURE-worker", planTraceId: plan.traceId, status: "succeeded", outcome: "completed", exitCode: 0,
      cliExitCode: 0, sessionId: "TEST-FIXTURE-session", modelSteps: 1, tools: { successes: 1 } };
    // Contract stubs for the delegation gate, confined to this disposable clone. Evidence, diff and verification are real.
    await save(job.directory, "omega-plan.json", plan);
    await save(job.directory, "omega-delegation.json", { traceId: "TEST-FIXTURE-delegation", callId: "TEST-FIXTURE-call", tool: "delegate_tirion", workerId: worker.id });
    await save(job.directory, "tirion.json", { ...worker, modelSteps: 0 });
    const candidate = { status: "awaiting-approval", target: job.target, file: job.file, finding: source.finding.id,
      patchSha256: verified.patchSha256, receipts: await receiptHashes(job.directory), startedAt };
    await save(job.directory, "candidate.json", candidate);
    const id = basename(job.directory);
    assert.equal((await get(`repairs/${id}`)).status, "stale", "Matching hashes do not authorize a failed delegation");
    await writeFile(join(job.directory, "tirion.json"), JSON.stringify(worker));
    await writeFile(join(job.directory, "candidate.json"), JSON.stringify({ ...candidate, receipts: await receiptHashes(job.directory) }));
    return { id, head: job.originalSha, verified };
  }
  const { id, verified, head } = await replay();
  const review = () => get(`repairs/${id}`);
  const { token, digest, status, diff, comparison } = await review();
  assert.equal(status, "pending");
  assert.equal(digest, verified.patchSha256);
  assert.match(diff, /\+.*width: 100%/);
  assert.deepEqual(comparison.before.layout, { viewport: 390, height: 844, left: 20, right: 560 });
  assert("geometry" in verified.observations);
  const g = verified.observations.geometry;
  assert.deepEqual(comparison.after.layout, { viewport: g.viewport, height: 844, left: g.left, right: g.right,
    pageWidth: g.pageWidth, visible: g.visible, clipped: g.clipped });
  const approve = { id, token, digest, confirmed: true };
  assert.equal((await request("apply", { ...approve, confirmed: false })).status, 400);
  assert.equal((await request("apply", { ...approve, digest: "0".repeat(64) })).status, 409);
  assert.equal((await request("apply", { ...approve, token: "not-reviewed" })).status, 409);
  const patch = join(root, "artifacts", id, "candidate.patch");
  await appendFile(patch, "changed since review");
  assert.equal((await request("apply", approve)).status, 409);
  const stale = await review();
  assert.equal(stale.status, "stale");
  assert.equal(stale.token, undefined);
  assert.equal(stale.diff, undefined);
  assert.equal(stale.patchChanged, true);
  assert.equal(stale.staleReason, "patch");
  assert.equal(git(root, "status", "--porcelain"), "");
  await writeFile(patch, diff);
  assert.equal((await request("apply", approve)).status, 409);
  assert.equal((await request("reject", { ...approve, token: (await review()).token })).status, 200);
  assert.equal((await review()).status, "rejected");
  await assert.rejects(reviewCandidate(join(root, "artifacts", id), digest), /rejected/);
  assert.equal(git(root, "status", "--porcelain"), "");

  const { id: another } = await replay();
  const branch = git(root, "rev-parse", "--abbrev-ref", "HEAD").trim();
  git(root, "switch", "-c", "test-fixture-other-branch");
  const historical = await get(`repairs/${another}`);
  assert.equal(historical.staleReason, "checkout");
  assert.equal(historical.verification.passed, true);
  assert.equal(historical.token, undefined);
  assert.deepEqual(historical.comparison, comparison);
  git(root, "switch", branch);
  const page = await openPage();
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const repairRoute = `**/api/repairs/${another}`;
  await page.route(repairRoute, route => route.abort());
  await page.getByRole("navigation").getByText("Repairs").click();
  await page.getByText("Unable to read this repair safely. Check the saved evidence.").waitFor();
  await page.unroute(repairRoute);
  const jobs = page.getByLabel("Repair job");
  await jobs.selectOption(id);
  await page.getByText("Rejected by a developer. The original evidence and patch are retained.").waitFor();
  await jobs.selectOption(another);
  await page.locator(".diff").waitFor();
  assert.equal(await page.getByLabel("Repair job").inputValue(), another);
  await page.getByRole("region", { name: "Screenshot viewer: Candidate in the verification run" }).waitFor();
  assert.equal(await page.getByRole("region", { name: "Screenshot viewer: Original inspection" }).getAttribute("tabindex"), "0");
  await accessible(page);
  await page.getByRole("heading", { name: "Recorded outcome comparison" }).waitFor();
  assert.match(await page.locator(".outcome-card").first().innerText(), /20–560 CSS px/);
  assert.match(await page.locator(".outcome-card").nth(1).innerText(), /390 CSS px/);
  assert.equal(await page.locator(".diff").textContent(), diff + "\n");
  await page.getByRole("button", { name: "Review & apply" }).click();
  const apply = page.getByRole("button", { name: "Apply patch" });
  assert(await apply.isDisabled());
  assert((await page.locator("dialog").innerText()).includes(digest));
  assert.equal(git(root, "diff"), "");
  await accessible(page);
  await page.getByRole("checkbox").check();
  await apply.click();
  await page.locator(".badge.applied").waitFor();
  assert.deepEqual(pageErrors, []);
  assert.equal(git(root, "diff"), diff);
  assert.equal(git(root, "diff", "--cached"), "");
  assert.equal(git(root, "rev-parse", "HEAD").trim(), head);
  for (const receipt of ["approval.json", "applied.json"]) {
    assert.equal(optional(folder(another), receipt).patchSha256, digest);
  }
});
