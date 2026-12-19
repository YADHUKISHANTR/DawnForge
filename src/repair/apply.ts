import { hash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readJob, receiptHashes } from "./candidate.ts";
import type { Evidence } from "./evidence.ts";
import { checkSource } from "./verify.ts";
import { candidateDiff, git, requireCheck, runGit, save, type Job } from "./worktree.ts";

// A read-only preflight uses the same checks as application, but never treats a saved digest as approval.
export async function reviewCandidate(input: string, approval?: string) {
  if (approval !== undefined) requireCheck(/^[0-9a-f]{64}$/.test(approval), "Expected the reviewed patch SHA-256");
  const { job, source, read } = await readJob(input);
  requireCheck(!lstatSync(join(job.directory, "rejected.json"), { throwIfNoEntry: false }), "Developer rejected this repair");
  const candidate = await read("candidate.json");
  requireCheck(candidate.status === "awaiting-approval" && (approval === undefined || candidate.patchSha256 === approval) &&
    isDeepStrictEqual(candidate.receipts, await receiptHashes(job.directory)), "Unapproved patch or changed receipts");
  requireCheck(candidate.target === job.target && candidate.file === job.file && candidate.finding === source.finding.id,
    "Mismatched repair job");
  const plan = await read("omega-plan.json");
  const delegation = await read("omega-delegation.json");
  const worker = await read("tirion.json");
  requireCheck(plan.traceId && plan.traceId === worker.planTraceId && plan.file === job.file && plan.finding === source.finding.id &&
    delegation.traceId && delegation.callId && delegation.tool === "delegate_tirion" && worker.id && delegation.workerId === worker.id &&
    worker.status === "succeeded" && worker.outcome === "completed" && worker.exitCode === 0 && worker.cliExitCode === 0 &&
    worker.sessionId && worker.modelSteps > 0 && worker.tools?.successes > 0, "Missing successful delegation");
  await applyVerified(job, source, candidate.patchSha256, approval);
}

// Reconstruct the diff from Git; never execute the on-disk patch as instructions.
export async function applyVerified(job: Job, source: Evidence, expected: string, approval?: string) {
  const { root, directory, file } = job;
  const verified = JSON.parse(await readFile(join(directory, "verification.json"), "utf8"));
  requireCheck(verified.passed === true && verified.patchSha256 === expected && verified.originalSha === job.originalSha &&
    verified.reportSha256 === source.reportSha256 && verified.observations?.resolved === true &&
    /^[\w-]+$/.test(verified.observations.run), "Missing matching verification or approval");
  requireCheck(hash("sha256", await readFile(join(directory, verified.observations.run, "inspection.json"))) ===
    verified.observations.inspectionSha256, "Verification report changed");
  await checkSource(job, source);
  const patch = await candidateDiff(job);
  requireCheck(patch.patchSha256 === expected && patch.fileSha256 === verified.fileSha256 &&
    (await readFile(join(directory, "candidate.patch"))).equals(Buffer.from(patch.diff)), "Candidate changed after verification");
  const path = join(root, file);
  const stat = await lstat(path);
  requireCheck(await realpath(path) === path && stat.isFile() && stat.nlink === 1 &&
    hash("sha256", await readFile(path)) === job.originalFileSha256 && git(root, "status", "--porcelain", "--", file).trimEnd() ===
      (job.target === "beacon" && job.newGameBase ? `?? ${file}` : ""),
  "Original target changed; refusing to overwrite developer work");
  const apply = (...flags: string[]) => runGit(root, ["apply", "--whitespace=error", `--include=${file}`, ...flags, "-"], patch.diff);
  apply("--check");
  if (approval === undefined) {
    console.log(`${file}: receipts, evidence and patch verified. SHA-256 ${expected}. No changes applied.`);
    return;
  }
  requireCheck(approval === patch.patchSha256, "Expected explicit approval of the verified patch");
  await save(directory, "approval.json", { patchSha256: approval, approvedAt: new Date().toISOString() });
  apply();
  await save(directory, "applied.json", { patchSha256: approval, file, appliedAt: new Date().toISOString(),
    fileSha256: hash("sha256", await readFile(path)) });
  console.log(`Applied ${file} as an unstaged edit. Review it with git diff.`);
}
