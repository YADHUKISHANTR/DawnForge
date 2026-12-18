import { hash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { inspectResilience } from "./engine.ts";

type Report = Awaited<ReturnType<typeof inspectResilience>>["report"];

// Only accept the run directory or inspection.json, never a URL or an arbitrary file.
export async function savedRun(input: string, root = "artifacts") {
  const path = resolve(input);
  const directory = basename(path) === "inspection.json" ? dirname(path) : path;
  if (dirname(directory) !== resolve(root) || !/^resilience-[\w-]+$/.test(basename(directory)) ||
      !(await lstat(directory)).isDirectory() || !(await lstat(join(directory, "inspection.json"))).isFile()) {
    throw new Error("Expected a local resilience run under artifacts.");
  }
  return directory;
}

function validateEvidence(report: Report) {
  if (report?.scenario !== "resilience" || report.truncated !== false || !Number.isFinite(Date.parse(report.finishedAt)) ||
      !Array.isArray(report.pages) || !report.pages.length || !Array.isArray(report.findings)) return false;
  const cases = new Set<string>();
  for (const page of report.pages) {
    const key = `${page.scenario}:${page.profile}`;
    if (cases.has(key) || !["healthy", "defective"].includes(page.profile) || typeof page.scenario !== "string" ||
        !Array.isArray(page.attempts) || !page.attempts.length || !Array.isArray(page.records) ||
        !page.attempts.every(a => typeof a.requestKey === "string" && !!a.finishedAt) ||
        !page.records.every(r => Number.isInteger(r.id)) || typeof page.reconnected !== "boolean" ||
        typeof page.after?.status !== "string" || typeof page.after.confirmation !== "string") return false;
    cases.add(key);
  }
  const ids = new Set<string>();
  for (const finding of report.findings) {
    if (!/^F[1-9]\d*$/.test(finding.id) || ids.has(finding.id) || !cases.has(`${finding.scenario}:${finding.profile}`) ||
        ![finding.kind, finding.severity, finding.expected, finding.actual].every(s => typeof s === "string" && s.trim())) return false;
    ids.add(finding.id);
  }
  return true;
}

export async function readEvidence(directory: string) {
  const bytes = await readFile(join(directory, "inspection.json"));
  const report: Report = JSON.parse(bytes.toString("utf8"));
  if (!validateEvidence(report)) throw new Error("Invalid or incomplete resilience report.");
  // Reuse only the compact case summary and findings. Never send paths, raw traces, or request keys.
  const observation = JSON.stringify({
    findings: report.findings.map(({ id, kind, severity, scenario, expected, actual }) =>
      ({ id, kind, severity, scenario, expected, actual })),
    cases: report.pages.map(({ profile, scenario, attempts, records, after, reconnected }) => ({
      profile, scenario, reconnected, ui: after.status, confirmation: after.confirmation,
      recordedIds: records.map(row => row.id), uniqueKeys: new Set(attempts.map(a => a.requestKey)).size,
      responses: attempts.map(a => ({
        browser: a.failure ?? a.status ?? null, server: a.upstreamStatus ?? null,
        droppedAfterCommit: a.committedBeforeDrop ?? null, delayMs: a.heldMs ?? null,
      })),
    })),
  });
  return { observation, ids: report.findings.map(f => f.id), reportSha256: hash("sha256", bytes) };
}
