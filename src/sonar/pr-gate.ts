import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { requireCheck, save } from "../repair/worktree.ts";
import { bindCommit, branchCommit } from "./candidate.ts";
import { candidateBranch, revisionPattern, sonarProject } from "./client.ts";
import { loadVerified, type Binding } from "./gate.ts";
import { checkName, GitHubPrClient, GitHubPrError, isDate, isText, prNumber, record, repository, repositoryId, sonarApp, targetBranch } from "./github.ts";
import { canonicalDir, prGateFile, readRecord, repairId, sonarRoot } from "./storage.ts";

const mode = "sonarqube-pr-quality-gate";
const maxAge = 15 * 60_000;
const pending = "sonarqube-pr-quality-gate-unverified";
const failed = "sonarqube-pr-quality-gate-failed";
const passed = "sonarqube-pr-quality-gate-passed";
const approval = "awaiting-developer-approval";
const reasons = ["pull-request-mismatch", "base-revision-mismatch", "required-protection-missing", "check-missing-or-ambiguous",
  "check-identity-or-pr-mismatch", "check-incomplete", "check-non-passing", "check-stale", "github-evidence-changed"] as const;

class RejectedPrEvidence extends Error {
  readonly reason: typeof reasons[number];
  constructor(reason: RejectedPrEvidence["reason"]) { super(reason); this.reason = reason; }
}
function check(value: unknown, reason: RejectedPrEvidence["reason"]): asserts value {
  if (!value) throw new RejectedPrEvidence(reason);
}

function ref(input: unknown, linked: boolean) {
  const { ref, sha, repo } = record(input);
  const r = record(repo);
  const repoMatches = r.id === repositoryId && (linked ? r.url === `https://api.github.com/repos/${repository}` :
    typeof r.full_name === "string" && r.full_name.toLowerCase() === repository.toLowerCase());
  check(repoMatches && isText(ref) && isText(sha) && revisionPattern.test(sha), linked ? "check-identity-or-pr-mismatch" : "pull-request-mismatch");
  return { ref, sha, repo: linked ? { id: r.id, url: r.url } : { id: r.id, full_name: r.full_name } };
}

function validateEvidence(input: unknown, number: number, revision: string, binding: Binding, now: number) {
  const samples = record(input);
  const pr = record(samples.pull);
  check(pr.number === number && prNumber(pr.id) && pr.state === "open" && pr.draft === false && pr.merged === false &&
    isDate(pr.created_at), "pull-request-mismatch");
  const head = ref(pr.head, false);
  const base = ref(pr.base, false);
  check(head.sha === revision && candidateBranch.test(head.ref) && base.ref === targetBranch, "pull-request-mismatch");
  const branch = record(samples.branch);
  check(base.sha === binding.base && branch.name === targetBranch && record(branch.commit).sha === binding.base, "base-revision-mismatch");
  check(branch.protected === true && branch.protection, "required-protection-missing");
  const protection = record(branch.protection);
  check(protection.enabled === true && protection.required_status_checks, "required-protection-missing");
  const requirements = record(protection.required_status_checks);
  check(requirements.enforcement_level === "everyone" && Array.isArray(requirements.contexts) && requirements.contexts.includes(checkName) &&
    Array.isArray(requirements.checks), "required-protection-missing");
  const required = requirements.checks.map(record).filter(entry => entry.context === checkName);
  check(required.length === 1 && required[0].app_id === sonarApp.id, "required-protection-missing");

  const checks = record(samples.checks);
  check(checks.total_count === 1 && Array.isArray(checks.check_runs) && checks.check_runs.length === 1, "check-missing-or-ambiguous");
  const run = record(checks.check_runs[0]);
  check(run.name === checkName && prNumber(run.id) && run.head_sha === revision && run.app &&
    Array.isArray(run.pull_requests) && run.pull_requests.length === 1, "check-identity-or-pr-mismatch");
  const app = record(run.app);
  const link = record(run.pull_requests[0]);
  check(app.id === sonarApp.id && app.slug === sonarApp.slug && link.id === pr.id && link.number === number &&
    link.url === `https://api.github.com/repos/${repository}/pulls/${number}`, "check-identity-or-pr-mismatch");
  const linkedHead = ref(link.head, true);
  const linkedBase = ref(link.base, true);
  check(linkedHead.ref === head.ref && linkedHead.sha === revision && linkedBase.ref === base.ref && linkedBase.sha === binding.base,
    "check-identity-or-pr-mismatch");
  check(run.status === "completed", "check-incomplete");
  check(isDate(run.started_at) && isDate(run.completed_at) && Date.parse(run.started_at) >= Math.max(Date.parse(binding.verifiedAt), Date.parse(pr.created_at)) &&
    Date.parse(run.completed_at) >= Date.parse(run.started_at) && Date.parse(run.completed_at) <= now, "check-stale");
  check(run.conclusion === "success", "check-non-passing");

  // Store only the GitHub fields used to establish the proof, not titles, bodies, arbitrary URLs or headers.
  return {
    pull: { id: pr.id, number: pr.number, state: pr.state, draft: pr.draft, merged: pr.merged, created_at: pr.created_at, head, base },
    branch: { name: branch.name, commit: { sha: base.sha }, protected: branch.protected, protection: { enabled: protection.enabled,
      required_status_checks: { enforcement_level: requirements.enforcement_level, contexts: [checkName],
        checks: [{ context: required[0].context, app_id: required[0].app_id }] } } },
    checks: { total_count: checks.total_count, check_runs: [{ id: run.id, name: run.name, head_sha: run.head_sha, status: run.status,
      conclusion: run.conclusion, started_at: run.started_at, completed_at: run.completed_at, app: { id: app.id, slug: app.slug },
      pull_requests: [{ url: link.url, id: link.id, number: link.number, head: linkedHead, base: linkedBase }] }] },
  };
}

type Evidence = ReturnType<typeof validateEvidence>;
type FailureReason = GitHubPrError["reason"] | RejectedPrEvidence["reason"];
type ResultFields = { version: 1; mode: typeof mode; project: typeof sonarProject; repository: typeof repository;
  number: number; revision: string; binding: Binding; checkedAt: string; approval: typeof approval };
export type PrGateResult = ResultFields & ({ state: typeof passed; evidence: Evidence } |
  { state: typeof pending | typeof failed; reason: FailureReason });

export async function queryPrGate(client: GitHubPrClient, number: number, revision: string, binding: Binding, clock = Date.now): Promise<PrGateResult> {
  requireCheck(prNumber(number) && revisionPattern.test(revision) && revision !== binding.base && isDate(binding.verifiedAt),
    "Expected a GitHub PR number and a distinct exact candidate commit");
  const fields = (): ResultFields => ({ version: 1, mode, project: sonarProject, repository, number, revision, binding,
    checkedAt: new Date(clock()).toISOString(), approval });
  const sample = async () => {
    const [pull, branch, checks] = await Promise.all([client.pull(number), client.branch(), client.checks(revision)]);
    return validateEvidence({ pull, branch, checks }, number, revision, binding, clock());
  };
  try {
    const evidence = await sample();
    // Catch a PR/base move, protection edit or replacement check during collection.
    check(JSON.stringify(evidence) === JSON.stringify(await sample()), "github-evidence-changed");
    return { ...fields(), state: passed, evidence };
  } catch (error) {
    if (!(error instanceof GitHubPrError || error instanceof RejectedPrEvidence)) throw error;
    return { ...fields(), state: error.reason === "check-non-passing" ? failed : pending, reason: error.reason };
  }
}

function prEvidenceDirectory(root: string, candidate: string, create = false) {
  requireCheck(repairId.test(candidate), "Invalid SonarQube candidate ID");
  const path = join(sonarRoot(root), `pr-gates-${candidate}`);
  if (create) mkdirSync(path, { recursive: true });
  return canonicalDir(path);
}

export async function verifyPrGate(root: string, directory: string, number: number, revision: string, client = new GitHubPrClient()) {
  const binding = loadVerified(directory);
  bindCommit(root, binding.base, revision, binding.patchSha256);
  const stamp = Date.now();
  const result = await queryPrGate(client, number, revision, binding);
  requireCheck(loadVerified(directory).verificationSha256 === binding.verificationSha256, "Candidate evidence changed while verifying its PR");
  if (result.state === passed) {
    requireCheck(branchCommit(root, result.evidence.pull.head.ref) === revision, "Local PR head branch does not match the verified candidate");
  }
  const destination = prEvidenceDirectory(root, basename(directory), true);
  const name = `pr-gate-${stamp}-${randomUUID()}.json`;
  try {
    await save(destination, `${name}.tmp`, result);
    await rename(join(destination, `${name}.tmp`), join(destination, name));
  } finally { await rm(join(destination, `${name}.tmp`), { force: true }); }
  return result;
}

export function cachedPrGate(root: string, directory: string, binding: Binding, now = Date.now()) {
  try {
    const destination = prEvidenceDirectory(root, basename(directory));
    const name = readdirSync(destination).filter(name => prGateFile.test(name)).sort().at(-1);
    if (!name) return;
    const result = JSON.parse(readRecord(destination, name)!.toString("utf8"));
    if (result.version !== 1 || result.mode !== mode || result.project !== sonarProject || result.repository !== repository ||
        result.approval !== approval || !prNumber(result.number) || !isText(result.revision) || !revisionPattern.test(result.revision) ||
        result.revision === binding.base || JSON.stringify(result.binding) !== JSON.stringify(binding) || !isDate(result.checkedAt) ||
        Date.parse(result.checkedAt) > now || now - Date.parse(result.checkedAt) > maxAge) return;
    bindCommit(root, binding.base, result.revision, binding.patchSha256);
    const info = { number: result.number, revision: result.revision, checkedAt: result.checkedAt, repository };
    if (result.state === passed) {
      const evidence = validateEvidence(result.evidence, result.number, result.revision, binding, Date.parse(result.checkedAt));
      if (branchCommit(root, evidence.pull.head.ref) !== result.revision) return;
      const checkRun = evidence.checks.check_runs[0];
      return { ...info, state: passed, branch: evidence.pull.head.ref, checkId: checkRun.id, completedAt: checkRun.completed_at, app: sonarApp.slug };
    }
    if (![...reasons, "github-unavailable", "github-rate-limited", "github-timeout", "github-invalid-response"].includes(result.reason) ||
        result.state !== (result.reason === "check-non-passing" ? failed : pending)) return;
    return { ...info, state: result.state as typeof pending | typeof failed, reason: result.reason as FailureReason };
  } catch { return undefined; }
}
