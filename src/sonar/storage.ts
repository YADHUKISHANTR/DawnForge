import { hash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { requireCheck } from "../repair/worktree.ts";
import { issueKeyPattern, revisionPattern, sonarProject } from "./client.ts";

export const scanId = /^scan-[a-zA-Z0-9]{6}$/;
export const repairId = /^candidate-[a-f0-9]{64}$/;
export const gateFile = /^gate-\d{13}-[a-f0-9-]{36}\.json$/;
export const prGateFile = /^pr-gate-\d{13}-[a-f0-9-]{36}\.json$/;
const files = new Set(["inspection.json", "decision.json", "omega-failure.json", "candidate.patch", "tirion.json", "verification.json"]);
export const sha256 = (bytes: string | Buffer) => hash("sha256", bytes);

export function canonicalDir(path: string) {
  requireCheck(lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && realpathSync.native(path) === path,
    "Missing or unsafe SonarQube directory");
  return path;
}

export function sonarRoot(root: string, create = false) {
  const path = join(root, ".dawnforge-sonar");
  if (create) mkdirSync(path, { recursive: true });
  return canonicalDir(path);
}

export function newScan(root: string) {
  return mkdtempSync(join(sonarRoot(root, true), "scan-"));
}

export function attemptId(base: string, issue: string) {
  requireCheck(revisionPattern.test(base) && issueKeyPattern.test(issue), "Invalid SonarQube issue identity or base");
  return `candidate-${sha256(JSON.stringify([sonarProject, base, issue]))}`;
}

// mkdir is the durable, exclusive claim. Losing power or the worker receipt never releases it.
export function claim(root: string, base: string, issue: string) {
  const path = join(sonarRoot(root, true), attemptId(base, issue));
  try { mkdirSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") requireCheck(false, "SonarQube repair already attempted for this issue and base");
    throw error;
  }
  return canonicalDir(path);
}

export function recordDir(root: string, id: string) {
  requireCheck(scanId.test(id) || repairId.test(id), "Invalid SonarQube record ID");
  return canonicalDir(join(sonarRoot(root), id));
}

export function readRecord(directory: string, file: string, optional = false) {
  requireCheck(files.has(file) || gateFile.test(file) || prGateFile.test(file), "Invalid SonarQube evidence name");
  const path = join(canonicalDir(directory), file);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (optional && !stat) return;
  requireCheck(stat?.isFile() && stat.nlink === 1 && stat.size <= 2_000_000 && realpathSync.native(path) === path,
    "Missing or unsafe SonarQube evidence file");
  return readFileSync(path);
}

export function records(root: string) {
  if (!lstatSync(join(root, ".dawnforge-sonar"), { throwIfNoEntry: false })) return [];
  return readdirSync(sonarRoot(root), { withFileTypes: true }).filter(e => e.isDirectory() && (scanId.test(e.name) || repairId.test(e.name)))
    .map(e => ({ id: e.name, directory: recordDir(root, e.name) }));
}

export function latestGateFile(directory: string) {
  requireCheck(repairId.test(basename(directory)), "Expected SonarQube candidate");
  return readdirSync(canonicalDir(directory)).filter(name => gateFile.test(name)).sort().at(-1);
}
