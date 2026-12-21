import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { rename, rm } from "node:fs/promises";
import { requireCheck, save } from "../repair/worktree.ts";
import { bindCommit, branchCommit, receiptHashes } from "./candidate.ts";
import { candidateBranch, issueKeyPattern, revisionPattern, SonarClient, SonarError, parseInspection, sonarProject, type Analysis, type Gate } from "./client.ts";
import { targetFile } from "./scope.ts";
import { attemptId, latestGateFile, readRecord, repairId, sha256 } from "./storage.ts";

const checkAge = 15 * 60_000;
const digest = /^[a-f0-9]{64}$/;
const time = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
const identifier = (value: unknown) => typeof value === "string" && /^[\w:.-]{1,256}$/.test(value);

export type Binding = { base: string; issue: string; patchSha256: string; verifiedAt: string; verificationSha256: string };
export type GateResult = { project: typeof sonarProject; branch: string; revision: string; checkedAt: string;
  analysis: Analysis | null; gate: Gate | null; state: "awaiting-sonarqube-analysis" | "sonarqube-quality-gate-passed" |
    "sonarqube-quality-gate-failed"; reason?: string; binding: Binding };

export function loadVerified(directory: string): Binding {
  const bytes = readRecord(directory, "verification.json")!;
  const v = JSON.parse(bytes.toString("utf8"));
  requireCheck(v?.passed === true && v.status === "local-verification-passed" && v.file === targetFile &&
    typeof v.base === "string" && revisionPattern.test(v.base) && typeof v.issue === "string" && issueKeyPattern.test(v.issue) &&
    typeof v.patchSha256 === "string" && digest.test(v.patchSha256) && basename(directory) === attemptId(v.base, v.issue) &&
    time(v.startedAt) && time(v.finishedAt) && Date.parse(v.startedAt) <= Date.parse(v.finishedAt) &&
    Array.isArray(v.checks) && v.checks.map((check: { name: string }) => check.name).join(",") === "typecheck,regression" &&
    v.checks.every((check: { exitCode: number; stdoutSha256: string; stderrSha256: string }) =>
      check.exitCode === 0 && digest.test(check.stdoutSha256) && digest.test(check.stderrSha256)), "Missing or invalid local verification");
  const raw = (name: string) => JSON.parse(readRecord(directory, name)!.toString("utf8"));
  const inspection = parseInspection(raw("inspection.json"));
  const decision = raw("decision.json");
  const worker = raw("tirion.json");
  requireCheck(inspection.project === sonarProject && inspection.source === "https://sonarcloud.io" && inspection.analysis?.revision === v.base &&
    inspection.truncated === false && inspection.issues.some(issue =>
      issue.key === v.issue && issue.file === targetFile && issue.rule === "typescript:S7737") &&
    decision.base === v.base && decision.issue === v.issue && decision.outcome === "delegated" &&
    identifier(decision.traceId) && decision.traceId === v.traceId && identifier(decision.callId) && decision.callId === v.callId &&
    decision.tool === v.tool && /^delegate_sonar_issue_\d+$/.test(decision.tool) &&
    identifier(worker.id) && worker.id === v.workerId && decision.workerId === worker.id && worker.planTraceId === v.traceId &&
    worker.status === "succeeded" && worker.outcome === "completed" && worker.exitCode === 0 && worker.cliExitCode === 0 &&
    identifier(worker.sessionId) && Number.isInteger(worker.modelSteps) && worker.modelSteps > 0 && worker.tools?.successes > 0 &&
    JSON.stringify(receiptHashes(directory)) === JSON.stringify(v.receipts) &&
    sha256(readRecord(directory, "candidate.patch")!) === v.patchSha256, "Changed or unbound SonarQube candidate evidence");
  return { base: v.base, issue: v.issue, patchSha256: v.patchSha256, verifiedAt: v.finishedAt, verificationSha256: sha256(bytes) };
}

export async function queryGate(client: SonarClient, branch: string, revision: string, binding: Binding, clock = Date.now): Promise<GateResult> {
  requireCheck(candidateBranch.test(branch) && revisionPattern.test(revision) && revision !== binding.base && time(binding.verifiedAt),
    "Expected a distinct candidate commit on a dedicated SonarQube branch");
  let analysis: Analysis | null = null;
  const result = (gate: Gate | null, reason?: string): GateResult => ({ project: sonarProject, branch, revision, binding,
    checkedAt: new Date(clock()).toISOString(), analysis, gate, reason,
    state: gate === "OK" ? "sonarqube-quality-gate-passed" : gate === "ERROR" || gate === "WARN"
      ? "sonarqube-quality-gate-failed" : "awaiting-sonarqube-analysis" });
  try {
    if (!await client.isCandidateBranch(branch)) return result(null, "Candidate branch not analyzed or is the project main branch");
    analysis = await client.latestAnalysis(branch);
    if (!analysis || analysis.revision !== revision) return result(null, "No latest analysis for the exact candidate commit");
    if (Date.parse(analysis.date) < Date.parse(binding.verifiedAt) || Date.parse(analysis.date) > clock() + 60_000) {
      return result(null, "Analysis timestamp does not follow local verification");
    }
    const gate = await client.gate(analysis.id);
    const latest = await client.latestAnalysis(branch);
    if (latest?.id !== analysis.id || latest.revision !== revision || latest.date !== analysis.date) {
      return result(null, "Branch analysis changed while reading its gate");
    }
    return result(gate, gate === "NONE" ? "Analysis has no quality gate" : undefined);
  } catch (error) {
    if (error instanceof SonarError) return result(null, error.code);
    throw error;
  }
}

export async function verifyGate(root: string, directory: string, branch: string, revision: string, client = new SonarClient()) {
  requireCheck(candidateBranch.test(branch) && revisionPattern.test(revision) && branchCommit(root, branch) === revision,
    "Expected the exact local commit on a dedicated dawnforge-sonar branch");
  const binding = loadVerified(directory);
  bindCommit(root, binding.base, revision, binding.patchSha256);
  const stamp = Date.now();
  const result = await queryGate(client, branch, revision, binding);
  requireCheck(branchCommit(root, branch) === revision && loadVerified(directory).verificationSha256 === binding.verificationSha256,
    "Candidate or branch changed while fetching its gate");
  const name = `gate-${stamp}-${randomUUID()}.json`;
  try {
    await save(directory, `${name}.tmp`, result);
    await rename(join(directory, `${name}.tmp`), join(directory, name));
  } finally { await rm(join(directory, `${name}.tmp`), { force: true }); }
  return { ...result, approval: "awaiting-developer-approval" };
}

export function cachedGate(root: string, directory: string, binding: Binding, now = Date.now()) {
  requireCheck(repairId.test(basename(directory)), "Invalid SonarQube candidate");
  const name = latestGateFile(directory);
  if (!name) return;
  const gate: GateResult = JSON.parse(readRecord(directory, name)!.toString("utf8"));
  if (gate.project !== sonarProject || JSON.stringify(gate.binding) !== JSON.stringify(binding) || !time(gate.checkedAt) ||
      Date.parse(gate.checkedAt) > now || now - Date.parse(gate.checkedAt) > checkAge ||
      !candidateBranch.test(gate.branch) || !revisionPattern.test(gate.revision)) return;
  try {
    requireCheck(branchCommit(root, gate.branch) === gate.revision, "Candidate branch moved");
    bindCommit(root, binding.base, gate.revision, binding.patchSha256);
    if (gate.state !== "awaiting-sonarqube-analysis") {
      requireCheck(gate.analysis?.revision === gate.revision && time(gate.analysis.date) &&
        Date.parse(gate.analysis.date) >= Date.parse(binding.verifiedAt) &&
        (gate.state === "sonarqube-quality-gate-passed" ? gate.gate === "OK" :
          gate.state === "sonarqube-quality-gate-failed" && (gate.gate === "ERROR" || gate.gate === "WARN")), "Unbound gate result");
    }
    return gate;
  } catch { return undefined; }
}
