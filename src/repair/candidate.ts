import { hash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { omegaFailure } from "../omega.ts";
import { delegate, type Plan } from "./delegate.ts";
import { loadFinding, type Evidence } from "./evidence.ts";
import { checkSource, verifyCandidate } from "./verify.ts";
import { git, prepare, projectRoot, RepairError, requireCheck, save, targets, type Job, type Target } from "./worktree.ts";

export async function readJob(input: string) {
  const root = await projectRoot();
  const directory = resolve(input);
  requireCheck(dirname(directory) === join(root, "artifacts") && await realpath(directory) === directory &&
    /^repair-(overflow|duplicate|beacon)-[\w-]+$/.test(basename(directory)), "Expected a local repair directory");
  const read = async (name: string) => JSON.parse(await readFile(join(directory, name), "utf8"));
  const { job, source }: { job: Job; source: Evidence } = await read("source.json");
  requireCheck(job.root === root && job.directory === directory && job.tree === join(directory, "tree") &&
    Object.hasOwn(targets, job.target) && job.file === targets[job.target], "Mismatched repair job");
  return { job, source, read };
}

export async function receiptHashes(directory: string) {
  const names = ["source.json", "omega-plan.json", "omega-delegation.json", "tirion.json", "verification.json"];
  return Object.fromEntries(await Promise.all(names.map(async name =>
    [name, hash("sha256", await readFile(join(directory, name)))])));
}

export async function generate(target: Target, input: string, onDirectory?: (directory: string) => void) {
  return run(target, await loadFinding(target, input), undefined, onDirectory);
}

// Retry only a failed startup, never a partially completed edit. Keep all prior receipts in place.
export async function retry(input: string) {
  const { job, source, read } = await readJob(input);
  const plan: Plan = await read("omega-plan.json");
  const worker = await read("tirion.json");
  requireCheck((await read("failure.json")).phase === "delegation" && worker.status === "failed" &&
    worker.modelSteps === 0 && worker.tools?.calls === 0 && worker.planTraceId === plan.traceId &&
    git(job.root, "rev-parse", "HEAD").trim() === job.originalSha, "Only a failed worker startup at the same revision can be retried");
  await checkSource(job, source);
  return run(job.target, source, { plan, from: basename(job.directory) });
}

async function run(target: Target, source: Evidence, previous?: { plan: Plan; from: string }, onDirectory?: (directory: string) => void) {
  const job = await prepare(target);
  onDirectory?.(job.directory);
  const startedAt = new Date().toISOString();
  await save(job.directory, "source.json", { job, source, startedAt, reusedPlanFrom: previous?.from });
  let phase = "delegation";
  try {
    const { plan, workerId, delegation } = await delegate(job, source, previous?.plan);
    console.log(`Omega: ${plan.traceId} / ${delegation.traceId}; worker: ${workerId}`);
    phase = "verification";
    const verification = await verifyCandidate(job, source);
    const candidate = { status: "awaiting-approval", target, file: job.file, finding: source.finding.id,
      patchSha256: verification.patchSha256, receipts: await receiptHashes(job.directory),
      startedAt, finishedAt: new Date().toISOString() };
    await save(job.directory, "candidate.json", candidate);
    console.log(`Verified ${job.file} against ${verification.observations.pages} page captures.`);
    console.log(`Review candidate.patch before approving SHA-256 ${candidate.patchSha256}. No changes applied.`);
    return candidate;
  } catch (error) {
    const reason = error instanceof RepairError ? error.message : phase === "delegation" ? omegaFailure(error) : "Local verification failed";
    await save(job.directory, "failure.json", { phase, reason, startedAt, finishedAt: new Date().toISOString() });
    throw new RepairError(`${phase}: ${reason}`);
  }
}
