import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { git, save } from "../src/repair/worktree.ts";
import type { Binding } from "../src/sonar/gate.ts";
import { GitHubPrClient } from "../src/sonar/github.ts";
import { cachedPrGate, queryPrGate, verifyPrGate } from "../src/sonar/pr-gate.ts";
import { attemptId, sha256, sonarRoot } from "../src/sonar/storage.ts";

// Synthetic GitHub API fixtures only; never create or stand in for live production receipts.
const repo = "YADHUKISHANTR/DawnForge";
const url = `https://api.github.com/repos/${repo}`;
const name = "SonarCloud Code Analysis";
const feature = "dawnforge-sonar/pr-fixture";
const app = { id: 12526, slug: "sonarqubecloud" };
const number = 21;
const headSha = "b".repeat(40);
const binding: Binding = { base: "a".repeat(40), issue: "FIXTURE-PR-ISSUE", patchSha256: "c".repeat(64),
  verificationSha256: "d".repeat(64), verifiedAt: "2026-01-08T09:00:00.000Z" };
const now = Date.parse("2026-01-08T09:13:00Z");
const stamp = () => now;

function fixture(revision = headSha, baseSha = binding.base) {
  const common = { id: 1501734040, full_name: repo, url };
  const head = { ref: feature, sha: revision, repo: { ...common } };
  const base = { ref: "main", sha: baseSha, repo: { ...common } };
  const pull = { id: 501, number, state: "open", draft: false, merged: false, created_at: "2026-01-08T09:10:00Z", head, base,
    body: "untrusted fixture text" };
  const branch = { name: "main", protected: true, commit: { sha: baseSha }, protection: { enabled: true,
    required_status_checks: { enforcement_level: "everyone", contexts: [name], checks: [{ context: name, app_id: app.id }] } } };
  const checks = { total_count: 1, check_runs: [{ id: 911, name, head_sha: revision, status: "completed", conclusion: "success",
    started_at: "2026-01-08T09:10:05Z", completed_at: "2026-01-08T09:12:00Z", app: { ...app }, pull_requests: [
      { id: pull.id, url: `${url}/pulls/${number}`, number, head: structuredClone(head), base: structuredClone(base) },
    ] }] };
  return { pull, branch, checks };
}

type Fixture = ReturnType<typeof fixture>;
function api(first: Fixture, second = first, override?: (path: keyof Fixture, init: RequestInit) => Response | Promise<Response>, revision = headSha) {
  const seen: string[] = [];
  const counts = { pull: 0, branch: 0, checks: 0 };
  const transport = (async (request: URL, init: RequestInit) => {
    assert.equal(request.origin, "https://api.github.com");
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).has("Authorization"), false);
    const path = request.pathname.slice(new URL(url).pathname.length);
    const key = path === `/pulls/${number}` ? "pull" : path === "/branches/main" ? "branch" : "checks";
    if (key === "checks") {
      assert.equal(path, `/commits/${revision}/check-runs`);
      assert.equal(request.searchParams.get("filter"), "latest");
      assert.equal(request.searchParams.get("check_name"), name);
    }
    seen.push(path);
    const data = counts[key]++ ? second : first;
    return override ? override(key, init) : Response.json(data[key]);
  }) as typeof fetch;
  return { client: new GitHubPrClient(transport, 250), seen };
}

const query = (f: Fixture, second?: Fixture) => queryPrGate(api(f, second).client, number, headSha, binding, stamp);

test("PR verification requires two consistent public GitHub snapshots and retains only bound evidence", async () => {
  const { client, seen } = api(fixture());
  const result = await queryPrGate(client, number, headSha, binding, stamp);
  assert.equal(result.state, "sonarqube-pr-quality-gate-passed");
  assert.equal(result.mode, "sonarqube-pr-quality-gate");
  assert.equal(result.approval, "awaiting-developer-approval");
  assert.equal(result.evidence.checks.check_runs[0].id, 911);
  assert.equal(result.evidence.pull.head.sha, headSha);
  assert.equal(result.evidence.pull.base.sha, binding.base);
  assert(!JSON.stringify(result).includes("untrusted fixture text"));
  assert.deepEqual(seen, [`/pulls/${number}`, "/branches/main", `/commits/${headSha}/check-runs`,
    `/pulls/${number}`, "/branches/main", `/commits/${headSha}/check-runs`]);
});

test("PR verification rejects a wrong repository, head, target or base and non-enforced protection", async () => {
  const cases: [string, (f: Fixture) => void][] = [
    ["pull-request-mismatch", f => { f.pull.head.repo.id = 42; }],
    ["pull-request-mismatch", f => { f.pull.base.repo.full_name = "other/DawnForge"; }],
    ["pull-request-mismatch", f => { f.pull.head.sha = binding.base; }],
    ["pull-request-mismatch", f => { f.pull.head.ref = "main"; }],
    ["pull-request-mismatch", f => { f.pull.base.ref = "develop"; }],
    ["pull-request-mismatch", f => { f.pull.number++; }],
    ["pull-request-mismatch", f => { f.pull.draft = true; }],
    ["pull-request-mismatch", f => { f.pull.state = "closed"; }],
    ["base-revision-mismatch", f => { f.pull.base.sha = headSha; }],
    ["base-revision-mismatch", f => { f.branch.commit.sha = headSha; }],
    ["required-protection-missing", f => { f.branch.protected = false; }],
    ["required-protection-missing", f => { f.branch.protection.enabled = false; }],
    ["required-protection-missing", f => { f.branch.protection.required_status_checks.enforcement_level = "non_admins"; }],
    ["required-protection-missing", f => { f.branch.protection.required_status_checks.checks[0].app_id = -1; }],
    ["required-protection-missing", f => { f.branch.protection.required_status_checks.checks = []; }],
  ];
  for (const [reason, mutate] of cases) {
    const f = fixture();
    mutate(f);
    const result = await query(f);
    assert.equal(result.state, "sonarqube-pr-quality-gate-unverified");
    assert.equal(result.reason, reason);
  }
});

test("only the completed latest check from the required App on this candidate PR can pass", async () => {
  const cases: [string, (f: Fixture, run: Fixture["checks"]["check_runs"][number]) => void][] = [
    ["check-missing-or-ambiguous", f => { f.checks = { total_count: 0, check_runs: [] }; }],
    ["check-missing-or-ambiguous", (f, run) => { f.checks.total_count++; f.checks.check_runs.push({ ...run, id: 912 }); }],
    ["check-identity-or-pr-mismatch", (_, run) => { run.app.id = 1; }],
    ["check-identity-or-pr-mismatch", (_, run) => { run.app.slug = "lookalike-app"; }],
    ["check-identity-or-pr-mismatch", (_, run) => { run.name = "Other Check"; }],
    ["check-identity-or-pr-mismatch", (_, run) => { run.head_sha = binding.base; }],
    ["check-identity-or-pr-mismatch", (_, run) => { run.pull_requests = []; }],
    ["check-identity-or-pr-mismatch", (_, run) => { run.pull_requests[0].number++; }],
    ["check-identity-or-pr-mismatch", (_, run) => { run.pull_requests[0].base.sha = headSha; }],
    ["check-incomplete", (_, run) => { run.status = "queued"; }],
    ["check-incomplete", (_, run) => { run.status = "in_progress"; }],
    ["check-non-passing", (_, run) => { run.conclusion = "failure"; }],
    ["check-non-passing", (_, run) => { run.conclusion = "neutral"; }],
    ["check-non-passing", (_, run) => { run.conclusion = "skipped"; }],
    ["check-stale", (_, run) => { run.started_at = "2026-01-08T08:59:00Z"; }],
    ["check-stale", (_, run) => { run.started_at = "2026-01-08T09:05:00Z"; }],
    ["check-stale", (_, run) => { run.completed_at = "2026-01-08T09:14:00Z"; }],
  ];
  for (const [reason, mutate] of cases) {
    const f = fixture();
    mutate(f, f.checks.check_runs[0]);
    const result = await query(f);
    assert.equal(result.state, reason === "check-non-passing" ? "sonarqube-pr-quality-gate-failed" : "sonarqube-pr-quality-gate-unverified");
    assert.equal(result.reason, reason);
  }
});

test("changed snapshots and invalid, throttled or unavailable GitHub responses fail closed", async () => {
  const changed = fixture();
  changed.checks.check_runs[0].id++;
  const result = await query(fixture(), changed);
  assert.equal(result.state, "sonarqube-pr-quality-gate-unverified");
  assert.equal(result.reason, "github-evidence-changed");
  const moved = fixture();
  moved.branch.commit.sha = headSha;
  assert.equal((await query(fixture(), moved)).state, "sonarqube-pr-quality-gate-unverified");
  const cases: [string, () => Response][] = [
    ["github-rate-limited", () => new Response(null, { status: 429 })],
    ["github-unavailable", () => new Response(null, { status: 404 })],
    ["github-unavailable", () => new Response(null, { status: 503 })],
    ["github-invalid-response", () => new Response("not JSON")],
    ["github-invalid-response", () => Response.json({}, { headers: { Link: '<https://example.invalid/>; rel="next"' } })],
    ["github-invalid-response", () => Response.json({ padding: "x".repeat(2_000_001) })],
  ];
  for (const [reason, reply] of cases) {
    const result = await queryPrGate(api(fixture(), undefined, reply).client, number, headSha, binding, stamp);
    assert.equal(result.state, "sonarqube-pr-quality-gate-unverified");
    assert.equal(result.reason, reason);
  }
  const timeout = new GitHubPrClient((async (_, init) => {
    await new Promise(resolve => setTimeout(resolve, 15));
    init?.signal?.throwIfAborted();
    return Response.json({});
  }) as typeof fetch, 1);
  const timedOut = await queryPrGate(timeout, number, headSha, binding, stamp);
  assert.equal(timedOut.state, "sonarqube-pr-quality-gate-unverified");
  assert.equal(timedOut.reason, "github-timeout");
});

test("cached PR verification rebinds the local commit, expires and never falls back to an older pass", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "dawnforge-pr-gate-fixture-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));
  git(root, "init", "--quiet");
  const commit = async (content: string) => {
    await writeFile(join(root, "fixture.txt"), `${content}\n`);
    git(root, "add", "fixture.txt");
    git(root, "-c", "user.name=PR fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", content);
    return git(root, "rev-parse", "HEAD").trim();
  };
  const base = await commit("fixture base");
  const revision = await commit("fixture candidate");
  git(root, "branch", feature, revision);
  const fingerprint = sha256(git(root, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--full-index",
    "--src-prefix=a/", "--dst-prefix=b/", "--binary", base, revision, "--"));
  const local = { ...binding, base, patchSha256: fingerprint };
  const id = attemptId(base, local.issue);
  const store = sonarRoot(root, true);
  const candidate = join(store, id);
  await mkdir(candidate);
  const { client } = api(fixture(revision, base), undefined, undefined, revision);
  // The real entry point refuses missing local verification before accepting any GitHub evidence.
  await assert.rejects(verifyPrGate(root, candidate, number, revision, client), /Missing or unsafe SonarQube evidence/);
  const pass = await queryPrGate(client, number, revision, local, stamp);
  assert.equal(pass.state, "sonarqube-pr-quality-gate-passed");
  const dir = join(store, `pr-gates-${id}`);
  await mkdir(dir);
  await save(dir, `pr-gate-${now}-00000000-0000-4000-8000-000000000000.json`, pass);
  assert.equal(cachedPrGate(root, candidate, local, now)?.state, pass.state);
  assert.equal(cachedPrGate(root, candidate, local, now + 900_001), undefined);
  assert.equal(cachedPrGate(root, candidate, { ...local, patchSha256: "0".repeat(64) }, now), undefined);
  git(root, "branch", "--force", feature, base);
  assert.equal(cachedPrGate(root, candidate, local, now), undefined);
  git(root, "branch", "--force", feature, revision);
  await save(dir, `pr-gate-${now + 1}-00000000-0000-4000-8000-000000000001.json`, { ...pass,
    state: "sonarqube-pr-quality-gate-unverified", reason: "github-unavailable", checkedAt: new Date(now + 1).toISOString(), evidence: undefined });
  assert.equal(cachedPrGate(root, candidate, local, now + 1)?.state, "sonarqube-pr-quality-gate-unverified");
});
