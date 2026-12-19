import { parseOptions, validateOptions } from "../overnight/options.ts";
import { operate } from "../overnight/runner.ts";
import { acquire, atomic, createRun, directory, load } from "../overnight/state.ts";
import { git, requireCheck } from "../repair/worktree.ts";
import { folder, history, snapshot } from "./artifacts.ts";
import { reviewer } from "./repairs.ts";

export type Input = Record<string, unknown>;
export class Conflict extends Error {}

function fields(data: Input, keys: string[]) {
  requireCheck(data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).length === keys.length &&
    keys.every(key => Object.hasOwn(data, key)), "Invalid fields");
}

function options(data: Input) {
  const hasEngines = data && Object.hasOwn(data, "engines");
  fields(data, ["mode", "duration", "interval", "confirmed", ...(hasEngines ? ["engines"] : [])]);
  const { mode, duration, interval, confirmed, engines } = data;
  requireCheck((mode === "overnight" || mode === "development" || mode === "local") &&
    typeof duration === "string" && typeof interval === "string" && confirmed === true, "Confirm run settings");
  const args = ["--duration", duration, "--interval", interval];
  if (hasEngines) {
    requireCheck(typeof engines === "string", "Expected an engine selection");
    args.push("--engines", engines);
  }
  if (mode === "local") args.push("--max-model-requests", "0", "--max-repairs", "0");
  return parseOptions(mode !== "overnight", args);
}

function selectRun(action: string, data: Input) {
  const head = git(".", "rev-parse", "HEAD").trim();
  const branch = git(".", "rev-parse", "--abbrev-ref", "HEAD").trim();
  if (git(".", "status", "--porcelain", "--", "demo")) throw new Conflict("The demo has local changes. Review them before starting.");
  if (action === "start") return createRun(options(data), head, branch);
  fields(data, ["id", "confirmed"]);
  requireCheck(action === "resume" && typeof data.id === "string" && data.confirmed === true, "Invalid resume");
  const { run, status } = snapshot(data.id);
  validateOptions(run.options);
  if (!["pending", "interrupted", "failed"].includes(status) || run.head !== head || run.branch !== branch) {
    throw new Conflict("Only unfinished runs on the original branch and revision can resume.");
  }
  return directory(data.id);
}

export function actions() {
  const { review, decide } = reviewer();
  const controller = new AbortController();
  let work: Promise<unknown> | undefined;
  async function execute(action: string, data: Input) {
    // Serialize launch and review decisions across dashboard instances, in addition to operate's per-run lock.
    const release = acquire(folder());
    if (!release) throw new Conflict("A run or repair decision is already active.");
    let running = false;
    try {
      if (history().some(r => r.status === "running")) throw new Conflict("An inspection is already running.");
      if (action === "apply" || action === "reject") {
        fields(data, ["id", "digest", "token", "confirmed"]);
        const { id, digest, token, confirmed } = data;
        requireCheck(typeof id === "string" && typeof digest === "string" && typeof token === "string" && confirmed === true,
          "Invalid confirmation");
        try { await decide(id, action, digest, token); }
        catch { throw new Conflict("Decision refused. Reopen the review and check the patch, evidence and base revision."); }
        return { id };
      }
      const dir = selectRun(action, data);
      work = operate(dir, controller.signal).catch(() => {
        const run = load(dir);
        atomic(dir, "dashboard-failure.json", JSON.stringify({ updatedAt: run.updatedAt }));
      }).finally(release);
      running = true;
      return { id: dir.id };
    } finally { if (!running) release(); }
  }
  return { execute, review, async close() { controller.abort(); await work; } };
}
