import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ArtifactDirectory } from "../artifact-paths.ts";
import { requireCheck } from "../repair/worktree.ts";
import type { GameReport } from "./engine.ts";
import { action } from "./replay.ts";
import { gameFingerprint } from "./site.ts";

export async function readGame(dir: ArtifactDirectory, complete = true) {
  requireCheck(/^game-[a-zA-Z0-9]{6}$/.test(dir.id ?? ""), "Expected a game artifact ID");
  const bytes = await readFile(dir.dashboardFile("inspection.json")!);
  const report: GameReport = JSON.parse(bytes.toString("utf8"));
  requireCheck(report.version === 1 && report.observation === "visible DOM" && Array.isArray(report.actions) && report.actions.length <= 30 &&
    Array.isArray(report.findings) && report.findings.length <= 12 && (!complete || report.outcome !== "running" && report.finishedAt &&
    Number.isFinite(Date.parse(report.finishedAt))), "Incomplete or invalid game report");
  return { report, reportSha256: hash("sha256", bytes) };
}

export async function gameEvidence(input: string, root: string) {
  const path = resolve(input);
  const artifacts = resolve(root, "artifacts");
  requireCheck(dirname(path) === artifacts, "Expected a local game inspection directory");
  const run = basename(path);
  const dir = ArtifactDirectory.root(artifacts).child(run);
  const { report, reportSha256 } = await readGame(dir);
  const finding = report.findings.find(f => f.kind === "game-score" && f.reproduction === "verified");
  requireCheck(finding && /^G[1-9]\d*$/.test(finding.id) && finding.inputs.length > 0 && finding.inputs.length <= 30 &&
    Object.hasOwn({ desktop: 1, tablet: 1, mobile: 1 }, finding.viewport.name) && await gameFingerprint() === report.fingerprint,
  "No verified Beacon Run score defect on this game version");
  finding.inputs.forEach(action);
  const image = await readFile(dir.screenshot(finding.screenshot));
  requireCheck(hash("sha256", image) === finding.screenshotSha256 && image.toString("hex", 0, 8) === "89504e470d0a1a0a", "Changed game screenshot");
  return { game: true as const, run, reportSha256, fingerprint: report.fingerprint,
    finding: { ...finding, selector: "#score", detail: finding.observed }, screenshot: { file: finding.screenshot, sha256: finding.screenshotSha256 } };
}