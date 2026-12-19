import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { AxeBuilder } from "@axe-core/playwright";
import { agent, tool } from "@future-agi/omega-sdk";
import { cli, model, runGameTurn } from "../src/omega.ts";
import { startDashboard } from "../src/dashboard/server.ts";
import { canAct, gameDefaults, inspectGame, validateLimits } from "../src/game/engine.ts";
import { action, actions, invariant, launchBrowser, observe, openBoard, probes, replay, viewports, type Action } from "../src/game/replay.ts";
import { gameFingerprint, gameFile, startGame } from "../src/game/site.ts";
import { parseOptions } from "../src/overnight/options.ts";
import { operate, reserve, settle } from "../src/overnight/runner.ts";
import { atomic, checkpoint, createRun, load, now, type Stage } from "../src/overnight/state.ts";
import { applyVerified, reviewCandidate } from "../src/repair/apply.ts";
import { loadFinding } from "../src/repair/evidence.ts";
import { verifyCandidate } from "../src/repair/verify.ts";
import { git, prepare, save } from "../src/repair/worktree.ts";

async function scratch(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "dawnforge-game-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test("Beacon Run permits only named controls and bounds each provider request and game input", () => {
  for (const bad of ["https://localhost/", "../../rules.js", "ArrowUp", "__proto__", "constructor", ["right"], { action: "right" }]) {
    assert.throws(() => action(bad), /approved/);
  }
  const limits = validateLimits({ ...gameDefaults, maxActions: 2, maxRequests: 3 });
  assert.equal(action("right"), "right");
  const signal = new AbortController().signal;
  assert(canAct(limits, 2, 1, signal));
  assert(!canAct(limits, 2, 2, signal));
  assert(!canAct(limits, 3, 1, signal));
  assert(!canAct(limits, 0, 0, AbortSignal.abort()));
  assert.throws(() => validateLimits({ ...limits, maxRequests: 31 }));
  assert.deepEqual(parseOptions(true, ["--engines", "all"]).engines, ["ui", "resilience", "game"]);
  assert.throws(() => parseOptions(true, ["--engines", "game,game"]));
});

// Stub only the text transport. Exercise the real SDK dispatcher without saving an episode or a receipt.
function offlineTurn(t: TestContext) {
  const inputs: Action[] = [];
  const tools = actions.map(input => tool({ name: `game_${input}`, description: input,
    async execute() { inputs.push(input); return input; } }));
  const player = agent({ name: "Game adapter test", model: model.id, tools, toolUseBehavior: "stop_on_first_tool",
    instructions: "Choose one available game control." });
  let reply: string | Error;
  const transport = t.mock.method(cli, "callTool", async () => {
    if (reply instanceof Error) throw reply;
    return { content: [{ type: "text", text: reply }] };
  });
  return { inputs, transport, turn(text: string | Error, signal = new AbortController().signal) {
    reply = text;
    return runGameTurn(player, "Test board", tools.map(t => t.name), signal);
  } };
}

test("game adapter dispatches one exact control per Omega final answer or empty-input tool selection", async t => {
  const { inputs, transport, turn } = offlineTurn(t);
  const first = await turn("Final Answer: game_right");
  assert.equal(first.tool, "game_right");
  assert(first.traceId && first.callId);
  const second = await turn("Action: game_pause\r\nAction Input: {}");
  assert.equal(second.tool, "game_pause");
  assert(second.traceId && second.callId);
  assert.deepEqual(inputs, ["right", "pause"]);
  assert.equal(transport.mock.callCount(), 2);
});

test("game adapter fails closed without retrying, guessing a move, or dispatching an aborted turn", async t => {
  const { inputs, transport, turn } = offlineTurn(t);
  const selection = "Action: game_up\nAction Input: {}";
  const rejected = ["", "right", "Final Answer: right", "Final Answer: game_down then game_left", "Final Answer: game_up\nObservation: done",
    "Action: game_right", "Action: game_right\nAction Input: null", 'Action: game_right\nAction Input: {"url":"/"}',
    "Action: delegate_tirion\nAction Input: {}", `${selection}\n${selection}`, `${selection}\nFinal Answer: game_up`, new Error("transport error")];
  for (const reply of rejected) await assert.rejects(turn(reply));
  await assert.rejects(turn(selection, AbortSignal.abort()));
  assert.equal(transport.mock.callCount(), rejected.length);
  assert.deepEqual(inputs, []);
});

test("real controls, replay verification, and responsive Beacon Run board", async t => {
  const game = await startGame();
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await game.close(); });
  const healthy = await replay(browser, game.url, "healthy", probes, "mobile");
  const defective = await replay(browser, game.url, "defective", probes, "mobile");
  assert.deepEqual(healthy.issues, []);
  assert.deepEqual(defective.issues.map(f => f.kind), ["game-score", "game-restart"]);
  assert.deepEqual(healthy.state, healthy.initial);
  const start = healthy.initial;
  assert.equal(start.position, 8);
  const paused = { ...start, phase: "Paused" };
  assert.deepEqual(invariant(start, paused, "pause"), []);
  assert.deepEqual(invariant(paused, { ...paused, cells: 1, score: 100 }, "right").map(f => f.kind), ["game-pause"]);
  assert.deepEqual(invariant(start, { ...start, position: 9 }).map(f => f.kind), ["game-state"]);
  assert.deepEqual(invariant(start, { ...start, phase: "Complete" }).map(f => f.kind), ["game-state"]);
  const duplicate = { ...start, board: start.board.map(row => row.replace("C", "@")) };
  assert.deepEqual(invariant(start, duplicate).map(f => f.kind), ["game-state"]);
  await assert.rejects(replay(browser, game.url, "healthy", Array<Action>(41).fill("right")), /action limit/);
  const path: Action[] = ["right", "left", "down", "down", "right", "right", "right", "right", "up", "up"];
  const complete = await replay(browser, game.url, "healthy", path);
  assert.equal(complete.state.phase, "Complete");
  assert.equal(complete.state.score, 300);
  assert.equal(complete.state.cells, 3);
  for (const name of ["desktop", "tablet", "mobile"] as const) {
    const board = await openBoard(browser, game.url, "healthy", name);
    try {
      const result = await new AxeBuilder({ page: board.page }).analyze();
      assert.deepEqual(result.violations.map(v => v.id), []);
      assert.equal((await observe(board.page)).overflow, 0);
      assert.deepEqual(board.page.viewportSize(), viewports[name]);
    } finally { await board.context.close(); }
  }
});

test("game-only overnight recovery adopts a finished local replay without replaying an autonomous turn", async t => {
  const workspace = await scratch(t);
  const runDir = createRun(parseOptions(true, ["--engines", "game", "--duration", "1s", "--max-model-requests", "0"]),
    git(".", "rev-parse", "HEAD").trim(), git(".", "rev-parse", "--abbrev-ref", "HEAD").trim(), workspace);
  const run = load(runDir);
  const attempt = randomUUID();
  const stage: Stage = { kind: "game", attempts: [attempt], status: "running", startedAt: now(), useModel: false };
  run.cycles.push({ number: 1, startedAt: now(), startedMs: 0, stages: [stage] });
  const dir = await mkdtemp(join(workspace, "game-"));
  const saved = join(dir, "inspection.json");
  const partial = { version: 1, fingerprint: await gameFingerprint(), observation: "visible DOM", outcome: "running", mode: "local",
    requests: 0, actions: [], findings: [] };
  await writeFile(saved, JSON.stringify(partial));
  atomic(runDir, `${attempt}.json`, JSON.stringify({ artifact: basename(dir) }));
  checkpoint(runDir, run);
  assert.equal(await settle(runDir, run, stage, () => {}, true), false);
  const { report } = await inspectGame({ ...gameDefaults, maxRequests: 0 }, workspace);
  assert.equal(report.outcome, "local-only");
  assert.equal(report.requests, 0);
  assert.deepEqual(report.actions, []);
  const generated = report.findings;
  assert.deepEqual(generated.map(f => f.kind), ["game-score", "game-restart"]);
  // Bind recovery to the actual report and images, not an invented successful episode.
  const all = await readdir(workspace);
  const finished = all.find(id => id.startsWith("game-") && id !== basename(dir));
  assert(finished);
  atomic(runDir, `${attempt}.json`, JSON.stringify({ artifact: finished, finished: true }));
  run.elapsedMs = 1_000;
  checkpoint(runDir, run);
  const final = await operate(runDir, new AbortController().signal);
  assert.equal(final.status, "completed");
  assert.equal(final.cycles[0].stages[0].game?.mode, "local");
  assert.equal(final.cycles[0].stages[0].observations?.length, 2);
  assert(final.events.some(e => e.event === "stage.recovered"));
  const next = { ...stage, attempts: [], useModel: false };
  final.options.maxModelRequests = 60;
  final.cycles[0].stages[0].useModel = true;
  reserve(final, next);
  assert.equal(next.useModel, false);
  assert.match(next.reason!, /already attempted/);
});

test("dashboard starts a game-only run and verifies, but does not implicitly approve, an isolated score patch", async t => {
  const root = await scratch(t);
  const cwd = process.cwd();
  git(cwd, "clone", "--quiet", "--local", "--no-hardlinks", ".", root);
  const file = join(root, gameFile);
  const rules = await readFile(new URL("../src/game/rules.js", import.meta.url), "utf8");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, rules);
  process.chdir(root);
  let server: Awaited<ReturnType<typeof startDashboard>> | undefined;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    server = await startDashboard();
    browser = await launchBrowser();
    const { origin, hash } = new URL(server.url);
    const headers = { "X-DawnForge": hash.slice(1), Origin: origin, "Content-Type": "application/json" };
    const get = async (route: string) => {
      const response = await fetch(`${origin}/api/${route}`, { headers });
      assert.equal(response.status, 200, route);
      return response.json();
    };
    assert.equal((await fetch(`${origin}/api/game`)).status, 403);
    const page = await browser.newPage();
    await page.goto(server.url);
    await page.getByRole("button", { name: "New run" }).click();
    await page.getByLabel("Mode", { exact: true }).selectOption("local");
    await page.getByLabel("Engines").selectOption("game");
    await page.getByLabel("Duration").fill("1s");
    await page.getByLabel("Inspection interval").fill("30s");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Start run" }).click();
    await page.locator("#state .completed").waitFor({ timeout: 90_000 });
    const runs = await get("runs");
    const run = await get(`runs/${runs[0].id}`);
    assert.deepEqual(run.engines, ["game"]);
    assert.equal(run.completedCycles, 1);
    assert.equal(run.games[0].outcome, "local-only");
    const id = run.games[0].artifact;
    const evidence = await get(`game/${id}`);
    assert.equal(evidence.findings.length, 2);
    assert.equal(evidence.requests, 0);
    assert.equal((await fetch(`${origin}/api/game/${id}/preview`, { headers })).headers.get("content-type"), "image/png");
    await page.getByRole("button", { name: "Game Playtester" }).click();
    await page.getByText("No AI-selected actions", { exact: false }).waitFor();
    const playable = await page.getByRole("link", { name: /Open playable/ }).getAttribute("href");
    assert(playable && new URL(playable).origin !== origin);
    await page.getByRole("button", { name: "Findings", exact: true }).click();
    await page.getByRole("button", { name: /Repeat energy cell/ }).click();
    await page.getByText(/Observed: Score/).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Morning Report" }).click();
    await page.getByText(/1 deterministic-only episode/).waitFor();

    const source = await loadFinding("beacon", join(root, "artifacts", id), root);
    const job = await prepare("beacon", root);
    assert(rules.includes("(defective || !state.cells.has(cell))"));
    await writeFile(join(job.tree, job.file), rules.replace("(defective || !state.cells.has(cell))", "!state.cells.has(cell)"));
    await save(job.directory, "source.json", { job, source, startedAt: now() });
    const verified = await verifyCandidate(job, source);
    assert(verified.passed && "after" in verified.observations);
    assert.equal(verified.observations.before.score, 200);
    assert.equal(verified.observations.after.score, 100);
    assert.equal(verified.observations.healthy.score, 100);
    await applyVerified(job, source, verified.patchSha256); // preflight only
    await assert.rejects(reviewCandidate(job.directory), /candidate.json/); // no delegation receipts are invented
    assert.equal(await readFile(file, "utf8"), rules);
    const repairId = basename(job.directory);
    const repair = await get(`repairs/${repairId}`);
    assert.equal(repair.status, "incomplete");
    assert.equal(repair.token, undefined);
    const response = await fetch(`${origin}/api/apply`, { method: "POST", headers,
      body: JSON.stringify({ id: repairId, digest: verified.patchSha256, token: "not-approved", confirmed: true }) });
    assert.equal(response.status, 409);
    assert.equal(git(root, "diff", "--cached"), "");
  } finally {
    await browser?.close();
    await server?.close();
    process.chdir(cwd);
  }
});