import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { appendFile, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startDemo } from "../demo/site.ts";
import { inspectSite } from "../src/engine.ts";
import { applyVerified } from "../src/repair/apply.ts";
import { parsePlan } from "../src/repair/delegate.ts";
import { loadFinding } from "../src/repair/evidence.ts";
import { verifyCandidate } from "../src/repair/verify.ts";
import { candidateDiff, git, prepare, type Job } from "../src/repair/worktree.ts";
import { inspectResilience } from "../src/resilience/engine.ts";

// No model calls or synthetic execution receipts. Fixture edits exercise the real verifier and patch gate.
async function scratch(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "dawnforge-repair-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  git(".", "clone", "--quiet", "--local", "--no-hardlinks", ".", root);
  return root;
}

async function edit(job: Job, from: string, to: string) {
  const path = join(job.tree, job.file);
  const old = await readFile(path, "utf8");
  assert(old.includes(from));
  await writeFile(path, old.replace(from, to));
}

test("repair plans bind the selected finding to exactly one permitted file", () => {
  const plan = { finding: "F11", file: "demo/style.css", rationale: "Allow the width to shrink on mobile." };
  const parse = (value: object) => parsePlan(`Final Answer: ${JSON.stringify(value)}`, plan.file, plan.finding);
  assert.deepEqual(parse(plan), plan);
  for (const change of [{ finding: "F1" }, { file: "../demo/style.css" }, { rationale: "" }, { command: "extra" }]) {
    assert.throws(() => parse({ ...plan, ...change }));
  }
  assert.throws(() => parsePlan(JSON.stringify(plan), plan.file, plan.finding));
});

test("CLI refuses implicit or malformed approval without calling a model", () => {
  for (const args of [[], ["apply", "artifacts/run"], ["apply", "artifacts/run", "--approve", "yes"]]) {
    const result = spawnSync(process.execPath, ["src/repair/run.ts", ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: repair|reviewed patch SHA-256/);
  }
});

test("Git ignores a checkout-local executable, hostile PATH and Git environment overrides", async t => {
  const root = await scratch(t);
  await writeFile(join(root, process.platform === "win32" ? "git.exe" : "git"), "not Git", { mode: 0o755 });
  // Poison the environment before the helper is imported, including any cached resolution.
  const moduleUrl = new URL("../src/repair/worktree.ts", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--input-type=module"], {
    cwd: root, encoding: "utf8",
    env: { PATH: root, GIT_EXEC_PATH: root, GIT_DIR: join(root, "missing"), ProgramFiles: root },
    input: `import { git } from ${JSON.stringify(moduleUrl)};
      process.stdout.write(git(".", "--exec-path"));
      process.stdout.write(git(".", "rev-parse", "HEAD"));`,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, git(root, "--exec-path") + git(root, "rev-parse", "HEAD"));
});

test("a detached worktree rejects no change, extra files, staging and dirty demo inputs", async t => {
  const root = await scratch(t);
  const job = await prepare("overflow", root);
  assert.equal(git(job.tree, "rev-parse", "--abbrev-ref", "HEAD").trim(), "HEAD");
  await assert.rejects(candidateDiff(job), /exactly one/);
  await edit(job, "540px", "100%");
  const extra = join(job.tree, ".env");
  await writeFile(extra, "");
  await assert.rejects(candidateDiff(job), /exactly one/);
  await rm(extra);
  git(job.tree, "add", "--", job.file);
  await assert.rejects(candidateDiff(job), /exactly one/);
  assert.equal(git(root, "status", "--porcelain"), "");
  await appendFile(join(root, job.file), "/* developer edit */");
  await assert.rejects(prepare("overflow", root), /Dirty demo/);
});

test("Chromium rejects a hidden strip and verifies visible mobile bounds; approval binds the reviewed bytes", async t => {
  const root = await scratch(t);
  const demo = await startDemo();
  const { directory } = await inspectSite(demo.url, join(root, "artifacts")).finally(demo.close);
  const source = await loadFinding("overflow", directory, root);
  await assert.rejects(loadFinding("duplicate", directory, root));
  const original = await readFile(join(directory, "inspection.json"));
  const hidden = await prepare("overflow", root);
  await edit(hidden, "width: 540px;", "display: none;");
  await assert.rejects(verifyCandidate(hidden, source), /defect remains/);
  assert.equal(JSON.parse(await readFile(join(hidden.directory, "verification.json"), "utf8")).passed, false);
  await assert.rejects(applyVerified(hidden, source, (await candidateDiff(hidden)).patchSha256), /verification/);

  await appendFile(join(root, "README.md"), "developer notes");
  const job = await prepare("overflow", root);
  const path = join(root, job.file);
  const before = await readFile(path);
  await edit(job, "width: 540px; max-width: none;", "width: 100%;");
  const result = await verifyCandidate(job, source);
  assert(result.passed && "geometry" in result.observations);
  assert.equal(result.observations.geometry.pageWidth, 390);
  assert.equal(result.observations.pages, 12);
  const patch = join(job.directory, "candidate.patch");
  const diff = await readFile(patch);
  assert.equal(hash("sha256", diff), result.patchSha256);
  await applyVerified(job, source, result.patchSha256);
  await assert.rejects(readFile(join(job.directory, "approval.json")), { code: "ENOENT" });
  await assert.rejects(applyVerified(job, source, result.patchSha256, "0".repeat(64)), /approval/);
  await appendFile(patch, "unexpected");
  await assert.rejects(applyVerified(job, source, result.patchSha256), /Candidate changed/);
  await writeFile(patch, diff);
  await appendFile(join(directory, "inspection.json"), " ");
  await assert.rejects(applyVerified(job, source, result.patchSha256), /evidence changed/);
  await writeFile(join(directory, "inspection.json"), original);
  assert.deepEqual(await readFile(path), before);
  await appendFile(path, "/* changed meanwhile */");
  await assert.rejects(applyVerified(job, source, result.patchSha256), /Original target changed/);
  await writeFile(path, before);
  await applyVerified(job, source, result.patchSha256, result.patchSha256);
  assert.match(git(root, "diff", "--", job.file), /\+.*width: 100%/);
  assert.equal(git(root, "diff", "--cached"), "");
  assert.equal(git(root, "rev-parse", "HEAD").trim(), job.originalSha);
  assert((await readFile(join(root, "README.md"), "utf8")).endsWith("developer notes"));
  assert.deepEqual(await loadFinding("overflow", directory, root), source);
});

test("booking verification replays the full matrix and proves one durable write for both lost responses", async t => {
  const root = await scratch(t);
  const { directory } = await inspectResilience(join(root, "artifacts"));
  const source = await loadFinding("duplicate", directory, root);
  assert("retry" in source);
  assert.equal(source.retry.recordedIds.length, 2);
  const job = await prepare("duplicate", root);
  await edit(job, "defective ? { ...booking, requestKey: crypto.randomUUID() } : booking", "booking");
  const result = await verifyCandidate(job, source);
  assert(result.passed && "retries" in result.observations);
  assert.equal(result.observations.pages, 14);
  assert.equal(result.observations.controls.length, 3);
  assert.deepEqual(result.observations.retries.map(r => r.profile), ["healthy", "defective"]);
  for (const retry of result.observations.retries) {
    assert.equal(retry.attempts, 2);
    assert.equal(retry.recordedIds.length, 1);
    assert.equal(retry.sameKey, true);
    assert.equal(retry.retryStatus, 200);
  }
  assert.deepEqual(await loadFinding("duplicate", directory, root), source);
  await appendFile(join(job.tree, job.file), "// later edit\n");
  await assert.rejects(applyVerified(job, source, result.patchSha256), /Candidate changed/);
  assert.equal(git(root, "status", "--porcelain"), "");
});
