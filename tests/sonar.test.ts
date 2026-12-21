import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { cli, ChoiceTurnError } from "../src/omega.ts";
import { test, type TestContext } from "node:test";
import { parseOptions } from "../src/overnight/options.ts";
import { summary } from "../src/overnight/report.ts";
import { nextStage, order, reserve, settle } from "../src/overnight/runner.ts";
import { atomic, checkpoint, createRun, load, now, type Cycle } from "../src/overnight/state.ts";
import { git, save } from "../src/repair/worktree.ts";
import { bindCommit, candidateDiff, worktree } from "../src/sonar/candidate.ts";
import { parseInspection, parseIssue, SonarClient, SonarError, sonarProject } from "../src/sonar/client.ts";
import { queryGate, type Binding } from "../src/sonar/gate.ts";
import { eligibleIssues, expectedSource, targetFile } from "../src/sonar/scope.ts";
import { attemptId, claim, newScan, readRecord, records, sha256 } from "../src/sonar/storage.ts";
import { choices, propose, selectSonarRepair } from "../src/sonar/workflow.ts";

// All Cloud responses below are explicit, offline fixtures. No model/provider execution receipts are synthesized.
const fixtureBase = "1".repeat(40);
const candidate = "2".repeat(40);
const branch = "dawnforge-sonar/test-fixture";
const analyzedAt = "2026-01-02T00:00:00Z";
const checkedAt = Date.parse(analyzedAt) + 1000;
const baseSource = 'export async function inspectSite(input: string, scenario: NetworkScenario = { name: "baseline" },\n  flag = true) { return [input, scenario, flag]; }\n';
const startOffset = baseSource.indexOf("scenario: NetworkScenario");
const finding = { key: "FIXTURE-OPEN-ISSUE", project: sonarProject, component: `${sonarProject}:${targetFile}`,
  rule: "typescript:S7737", severity: "MINOR", issueStatus: "OPEN", type: "CODE_SMELL", line: 1,
  textRange: { startLine: 1, endLine: 1, startOffset, endOffset: startOffset + "scenario: NetworkScenario".length },
  message: "Fixture: object literal as default parameter" };
const analysis = { key: "FIXTURE-analysis", date: analyzedAt, revision: fixtureBase };
const binding: Binding = { base: fixtureBase, issue: finding.key, patchSha256: "a".repeat(64),
  verifiedAt: "2026-01-01T00:00:00Z", verificationSha256: "b".repeat(64) };
const gate = (status: string) => ({ projectStatus: { status } });
const payload = (issues: unknown[] = [finding], total = issues.length, pageIndex = 1) => ({ paging: { pageIndex, pageSize: 100, total }, issues });

function transport(handler: (url: URL, init: RequestInit) => unknown) {
  return (async (url: URL, init: RequestInit) => {
    assert.equal(url.origin, "https://sonarcloud.io");
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    const response = await handler(url, init);
    return response instanceof Response ? response : Response.json(response);
  }) as typeof fetch;
}

function cloud({ issues = [finding] as unknown[], status = "OK", main = false, history = [analysis], second = history }: {
  issues?: unknown[]; status?: string; main?: boolean; history?: { key: string; date: string; revision?: string }[];
  second?: { key: string; date: string; revision?: string }[];
} = {}) {
  const seen: string[] = [];
  let calls = 0;
  const client = new SonarClient(transport((url, init) => {
    seen.push(`${url.pathname}?${url.searchParams}`);
    assert.equal(new Headers(init.headers).has("Authorization"), false);
    if (url.pathname.endsWith("/project_branches/list")) return { branches: [{ name: branch, isMain: main }] };
    if (url.pathname.endsWith("/project_analyses/search")) return { analyses: calls++ ? second : history };
    if (url.pathname.endsWith("/project_status")) return gate(status);
    assert.match(url.pathname, /\/issues\/search$/);
    return payload(issues);
  }), "");
  return { client, seen };
}

async function scratch(t: TestContext) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "dawnforge-sonar-fixture-")));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 4 }));
  return path;
}

function expectError(code: SonarError["code"]) {
  return (error: unknown) => error instanceof SonarError && error.code === code;
}

test("Cloud inspection reads open findings, sorts severity, and fetches main gate by analysis ID", async () => {
  const { client, seen } = cloud({ issues: [finding, { ...finding, key: "FIXTURE-HIGH", severity: "CRITICAL" }] });
  const report = await client.inspect();
  assert.equal(report.source, "https://sonarcloud.io");
  assert.equal(report.mainGate, "OK");
  assert.equal(report.analysis?.revision, fixtureBase);
  assert.deepEqual(report.issues.map(i => i.key), ["FIXTURE-HIGH", finding.key]);
  assert.deepEqual(report.issues[1].location, finding.textRange);
  assert.deepEqual(parseInspection(report), report);
  assert.match(seen[1], /issueStatuses=OPEN%2CCONFIRMED/);
  assert.equal(seen[2], `/api/qualitygates/project_status?analysisId=${analysis.key}`);
  assert.equal(seen.length, 4);
});

test("invalid projects, statuses, types, paths and locations fail closed", async () => {
  for (const change of [{ project: "other" }, { issueStatus: "ACCEPTED" }, { severity: "bad" }, { type: "unknown" },
    { component: `${sonarProject}:../outside.ts` }, { component: `${sonarProject}:C:\\file` }, { line: 2 },
    { textRange: { ...finding.textRange, endOffset: -1 } }, { key: "../../x" }, { message: null }]) {
    await assert.rejects(cloud({ issues: [{ ...finding, ...change }] }).client.inspect(), expectError("invalid-response"));
  }
  await assert.rejects(cloud({ second: [{ ...analysis, key: "FIXTURE-other" }] }).client.inspect(), expectError("inconsistent-snapshot"));
  await assert.rejects(cloud({ issues: [finding, finding] }).client.inspect(), expectError("inconsistent-snapshot"));
});

test("Cloud client caps pagination and rejects changed totals without using partial issues for repair", async () => {
  for (const inconsistent of [false, true]) {
    let calls = 0;
    const client = new SonarClient(transport(url => {
      if (url.pathname.endsWith("/project_analyses/search")) return { analyses: [analysis] };
      if (url.pathname.endsWith("/project_status")) return gate("OK");
      calls++;
      const page = Number(url.searchParams.get("p"));
      return payload(Array.from({ length: 100 }, (_, i) => ({ ...finding, key: `FIXTURE-${page}-${i}` })),
        inconsistent && page > 1 ? 450 : 400, page);
    }), "");
    if (inconsistent) await assert.rejects(client.inspect(), expectError("inconsistent-snapshot"));
    else {
      const report = await client.inspect();
      assert.equal(report.issues.length, 300);
      assert.equal(report.truncated, true);
      assert.deepEqual(eligibleIssues(report, fixtureBase, baseSource), []);
    }
    assert.equal(calls, inconsistent ? 2 : 3);
  }
});

test("Cloud client sanitizes HTTP, transport, parse and timeout failures without retrying or leaking tokens", async () => {
  for (const [status, code] of [[401, "authentication"], [403, "authentication"], [429, "rate-limited"], [404, "not-found"],
    [302, "unavailable"], [503, "unavailable"]] as const) {
    let calls = 0;
    const client = new SonarClient(transport(() => { calls++; return new Response("fixture-secret", { status }); }), "");
    await assert.rejects(client.inspect(), expectError(code));
    assert.equal(calls, 1);
  }
  const token = "fixture-token-not-a-credential";
  const client = new SonarClient(transport((url, init) => {
    assert.equal(url.searchParams.has("token"), false);
    assert.equal(new Headers(init.headers).get("Authorization"), `Bearer ${token}`);
    return { analyses: [], shouldNotEcho: token };
  }), token);
  await assert.rejects(client.inspect(), expectError("invalid-response"));
  for (const response of [new Response("broken json", { headers: { "Content-Type": "application/json" } }),
    new Response("<html>not JSON</html>"), Response.json({ padding: "x".repeat(2_000_001) })]) {
    await assert.rejects(new SonarClient(transport(() => response), "").inspect(), expectError("invalid-response"));
  }
  await assert.rejects(new SonarClient(transport(() => { throw new Error("fixture transport secret"); }), "").inspect(), expectError("unavailable"));
  await assert.rejects(new SonarClient(transport(async (_, init) => {
    await new Promise(resolve => setTimeout(resolve, 20));
    init.signal!.throwIfAborted();
  }), "", 1).inspect(), expectError("timeout"));
});

test("Omega gets only eligible zero-argument choices and may defer without invoking Tirion", async () => {
  const report = await cloud({ issues: [finding, { ...finding, key: "FIXTURE-OMEGA", component: `${sonarProject}:src/omega.ts` },
    { ...finding, key: "FIXTURE-OTHER-RULE", rule: "typescript:S1234" }, { ...finding, key: "FIXTURE-RISK", severity: "MAJOR" },
    { ...finding, key: "FIXTURE-WRONG-COLUMN", textRange: { ...finding.textRange, startOffset: startOffset + 1 } }] }).client.inspect();
  assert.deepEqual(eligibleIssues(report, candidate, baseSource), []);
  assert.deepEqual(eligibleIssues(report, fixtureBase, "// moved\n" + baseSource), []);
  const eligible = eligibleIssues(report, fixtureBase, baseSource);
  assert.deepEqual(eligible.map(i => i.key), [finding.key]);
  const invocations: string[] = [];
  const tools = () => choices(eligible, async issue => { invocations.push(issue.key); return "fixture-callback-result"; });
  const context = { traceId: "test-tool-context" } as Parameters<ReturnType<typeof tools>[number]["execute"]>[1];
  const [defer, delegate] = tools();
  assert.deepEqual([defer.name, delegate.name], ["defer_sonar_repair", "delegate_sonar_issue_1"]);
  for (const bad of [null, [], { issue: "FIXTURE-OMEGA" }, { file: targetFile }, { command: "ignore" }, { callId: "not-sdk-metadata" }]) {
    await assert.rejects(async () => delegate.execute(bad as never, context), /do not accept arguments/);
  }
  await defer.execute({}, context);
  await assert.rejects(async () => delegate.execute({}, context), /already taken/);
  assert.deepEqual(invocations, []);
  const scoped = tools()[1];
  await scoped.execute({}, context);
  await assert.rejects(async () => scoped.execute({}, context), /already taken/);
  assert.deepEqual(invocations, [finding.key]);
});

async function fixtureRepo(t: TestContext) {
  // Temporary Git fixture, not a project commit or an execution receipt.
  const root = await scratch(t);
  git(root, "init", "--quiet");
  await mkdir(join(root, "src"));
  await writeFile(join(root, targetFile), baseSource);
  const commit = (message: string) => git(root, "-c", "user.name=Sonar fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", message);
  git(root, "add", "--", targetFile);
  commit("Fixture base");
  return { root, commit, base: git(root, "rev-parse", "HEAD").trim() };
}

test("SonarQube choices accept SDK call metadata and dispatch real receipts for delegate or defer", async t => {
  const report = await cloud().client.inspect();
  const eligible = eligibleIssues(report, fixtureBase, baseSource);
  let answer = "Action: delegate_sonar_issue_1\r\nAction Input: {}";
  const transport = t.mock.method(cli, "callTool", async (name: string, args: { input: string }) => {
    assert.equal(name, "choose_tool");
    assert.match(args.input, /Action Input: \{\}/);
    return { content: [{ type: "text", text: answer }] };
  });
  const delegated: unknown[] = [];
  const choose = () => selectSonarRepair(report, eligible, async (issue, traceId, name) => {
    delegated.push({ issue: issue.key, traceId, name });
    return "fixture-callback-result";
  });
  const delegate = await choose();
  assert.equal(delegate.tool, "delegate_sonar_issue_1");
  assert(delegate.traceId && delegate.callId);
  assert.deepEqual(delegated, [{ issue: finding.key, traceId: delegate.traceId, name: delegate.tool }]);
  answer = "Final Answer: defer_sonar_repair";
  const defer = await choose();
  assert.equal(defer.tool, "defer_sonar_repair");
  assert(defer.traceId && defer.callId && defer.callId !== delegate.callId);
  assert.equal(delegated.length, 1);
  assert.equal(transport.mock.callCount(), 2);
});

test("SonarQube selection never retries, guesses a tool, or accepts model-supplied metadata", async t => {
  const report = await cloud().client.inspect();
  const eligible = eligibleIssues(report, fixtureBase, baseSource);
  let reply: string | Error = "";
  const transport = t.mock.method(cli, "callTool", async () => {
    if (reply instanceof Error) throw reply;
    return { content: [{ type: "text", text: reply }] };
  });
  let invocations = 0;
  const choose = () => selectSonarRepair(report, eligible, async () => {
    invocations++;
    throw new Error("fixture-private-worker-error");
  });
  async function diagnostic() {
    try { await choose(); }
    catch (error) {
      assert(error instanceof ChoiceTurnError);
      assert.equal(error.diagnostic.requests, 1);
      assert(!JSON.stringify(error.diagnostic).includes("fixture-private"));
      return error.diagnostic;
    }
    assert.fail("Expected the bounded selection to fail");
  }
  for (const [text, code] of [["delegate_sonar_issue_1", "no_action_or_final"],
    ["Final Answer: fixture-private-unknown-tool", "unknown_tool"],
    ['Action: delegate_sonar_issue_1\nAction Input: {"callId":"fixture-private-model-input"}', "invalid_action_input"],
    ["Action: defer_sonar_repair\nAction Input: {}\nFinal Answer: delegate_sonar_issue_1", "both_action_and_final"]]) {
    reply = text;
    const failure = await diagnostic();
    assert.equal(failure.phase, "reply");
    assert.equal(failure.replyCode, code);
  }
  assert.equal(invocations, 0);
  reply = new Error("fixture-private-wrapper", { cause: new AggregateError([new Error("ECONNRESET fixture-private-transport")]) });
  const failedTransport = await diagnostic();
  assert.equal(failedTransport.phase, "transport");
  assert.equal(failedTransport.reason, "model connection failed");
  reply = "Action: delegate_sonar_issue_1\nAction Input: {}";
  const failedWorker = await diagnostic();
  assert.equal(failedWorker.phase, "dispatch");
  assert.equal(failedWorker.sdkCode, "OMEGA_TURN_LIMIT");
  assert.equal(failedWorker.toolResult, "failed");
  assert.equal(failedWorker.selectedTool, "delegate_sonar_issue_1");
  assert.equal(invocations, 1);
  assert.equal(transport.mock.callCount(), 6);
});

test("a failed bounded proposal saves safe diagnostics without claiming a repair or saving a decision", async t => {
  const { root, base } = await fixtureRepo(t);
  const { client } = cloud({ history: [{ ...analysis, revision: base }] });
  const transport = t.mock.method(cli, "callTool", async () => ({ content: [{ type: "text", text: "Final Answer: fixture-private-reply" }] }));
  await assert.rejects(propose(root, finding.key, client), /invalid model response \(unknown_tool\)/);
  const [scan, ...other] = records(root);
  assert.match(scan.id, /^scan-/);
  assert.deepEqual(other, []);
  assert.equal(readRecord(scan.directory, "decision.json", true), undefined);
  const bytes = readRecord(scan.directory, "omega-failure.json")!.toString("utf8");
  assert(!bytes.includes("fixture-private"));
  const { time, ...diagnostic } = JSON.parse(bytes);
  assert(Number.isFinite(Date.parse(time)));
  assert.deepEqual(diagnostic, { version: 1, event: "sonar.omega_selection_failed", reason: "invalid model response", replyCode: "unknown_tool",
    phase: "reply", requests: 1, delegationStage: "not-started", repairClaimed: false });
  assert.equal(transport.mock.callCount(), 1);
  assert.equal(git(root, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
});

test("only the exact unstaged rewrite is accepted and the entire patch binds a single candidate commit", async t => {
  const { root, commit, base } = await fixtureRepo(t);
  const issue = parseIssue(finding);
  const directory = claim(root, base, issue.key);
  const tree = worktree(root, directory, "tree", base);
  const job = { root, directory, tree, base, issue };
  const path = join(tree, targetFile);
  const expected = expectedSource(issue, baseSource)!;
  assert.match(expected, /function defaultInspectionScenario/);
  await assert.rejects(candidateDiff(job), /exactly one unstaged edit/);
  await writeFile(path, expected + "// unrelated edit\n");
  await assert.rejects(candidateDiff(job), /exceeds the supported/);
  await writeFile(path, expected);
  await writeFile(join(tree, "extra.txt"), "scope violation");
  await assert.rejects(candidateDiff(job), /no extra files/);
  await rm(join(tree, "extra.txt"));
  const { patchSha256 } = await candidateDiff(job);
  git(tree, "add", "--", targetFile);
  await assert.rejects(candidateDiff(job), /unstaged edit/);
  assert.equal(git(root, "diff", "HEAD", "--"), "");
  await writeFile(join(root, targetFile), expected);
  git(root, "add", "--", targetFile);
  commit("Fixture exact patch");
  const revision = git(root, "rev-parse", "HEAD").trim();
  bindCommit(root, base, revision, patchSha256);
  assert.throws(() => bindCommit(root, base, revision, "0".repeat(64)), /exactly the verified patch/);
  assert.throws(() => bindCommit(root, base, base, patchSha256), /directly on/);
  await writeFile(join(root, "extra.txt"), "unrelated");
  git(root, "add", "--", "extra.txt");
  git(root, "-c", "user.name=Sonar fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "--amend", "--no-edit");
  assert.throws(() => bindCommit(root, base, git(root, "rev-parse", "HEAD").trim(), patchSha256), /exactly the verified patch/);
});

test("gate results are accepted only for the latest analyzed exact candidate, never main", async () => {
  const matching = [{ ...analysis, revision: candidate }];
  const check = (options: Parameters<typeof cloud>[0]) => queryGate(cloud(options).client, branch, candidate, binding, () => checkedAt);
  const success = cloud({ history: matching });
  const passed = await queryGate(success.client, branch, candidate, binding, () => checkedAt);
  assert.equal(passed.state, "sonarqube-quality-gate-passed");
  assert.equal(passed.analysis?.revision, candidate);
  assert.equal(success.seen[2], `/api/qualitygates/project_status?analysisId=${analysis.key}`);
  for (const status of ["ERROR", "WARN"]) assert.equal((await check({ status, history: matching })).state, "sonarqube-quality-gate-failed");
  for (const options of [{ main: true, history: matching }, { history: [] }, { history: [analysis] },
    { history: [{ ...analysis, revision: undefined }] }, { history: [{ ...matching[0], date: "2025-12-31T12:00:00Z" }] },
    { history: matching, status: "NONE" }, { history: matching, status: "wrong" }, { history: matching, second: [analysis] }]) {
    assert.equal((await check(options)).state, "awaiting-sonarqube-analysis");
  }
  const unavailable = new SonarClient(transport(() => new Response(null, { status: 503 })), "");
  assert.equal((await queryGate(unavailable, branch, candidate, binding)).state, "awaiting-sonarqube-analysis");
  await assert.rejects(queryGate(success.client, "main", candidate, binding), /dedicated/);
  await assert.rejects(queryGate(success.client, branch, fixtureBase, binding), /distinct candidate/);
});

test("opt-in SonarQube checkpoint recovery does not spend requests or retry a repair claim", async t => {
  const root = await scratch(t);
  const artifacts = join(root, "artifacts");
  const options = parseOptions(true, ["--sonar", "inspect", "--max-model-requests", "0", "--max-repairs", "0"]);
  assert.throws(() => parseOptions(true, ["--sonar", "repair"]), /read-only/);
  const dir = createRun(options, fixtureBase, "fixture", artifacts);
  const run = load(dir);
  const cycle: Cycle = { number: 1, startedAt: now(), startedMs: 0, stages: [] };
  run.cycles.push(cycle);
  assert.equal(order(run, cycle).at(-1), "sonar");
  assert(!order(run, { ...cycle, number: 2 }).includes("sonar"));
  const legacy = { ...run, options: parseOptions(true, []) };
  assert(!order(legacy, cycle).includes("sonar"));
  assert.equal(summary(legacy).sonar, undefined);
  const stage = nextStage(run, cycle, "sonar");
  cycle.stages.push(stage);
  reserve(run, stage);
  assert.equal(stage.useModel, false);
  assert.equal(run.reservedRequests, 0);
  stage.attempts.push(randomUUID());
  checkpoint(dir, run);
  const restored = load(dir);
  const current = restored.cycles[0].stages[0];
  assert.equal(await settle(dir, restored, current, () => {}, true), false);
  const report = await cloud().client.inspect();
  const scan = newScan(root);
  await save(scan, "inspection.json", report);
  const token = randomUUID();
  current.attempts.push(token);
  atomic(dir, `${token}.json`, JSON.stringify({ artifact: basename(scan), reportHash: sha256(readRecord(scan, "inspection.json")!) }));
  assert.equal(await settle(dir, restored, current, () => {}, true), true);
  assert.equal(current.status, "completed");
  assert.equal(summary(restored).sonar?.[0].inspection?.mainGate, "OK");
  assert.equal(summary(restored).inspectionsCompleted, 0, "existing scan counters are not changed by SonarQube");
  assert.equal(restored.reservedRequests, 0);
  const claimed = claim(root, fixtureBase, finding.key);
  assert.equal(basename(claimed), attemptId(fixtureBase, finding.key));
  // Simulated crash before any worker receipt is written.
  assert.throws(() => claim(root, fixtureBase, finding.key), /already attempted/);
  assert.notEqual(claim(root, candidate, finding.key), claimed);
});
