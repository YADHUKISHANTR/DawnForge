import { fork } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { ArtifactDirectory, attemptPattern, repairPattern, scanPattern } from "../artifact-paths.ts";
import { reviewCandidate } from "../repair/apply.ts";
import { readJob } from "../repair/candidate.ts";
import { bookingControls, uiControls, type BookingReport, type UiReport } from "../repair/evidence.ts";
import { requireCheck } from "../repair/worktree.ts";
import { readEvidence } from "../resilience/evidence.ts";
import { readGame } from "../game/evidence.ts";
import { gameObservation, observation } from "./report.ts";
import { isScan, type Candidate, type Run, type Stage } from "./state.ts";
import { parseInspection } from "../sonar/client.ts";
import { readRecord, recordDir, scanId } from "../sonar/storage.ts";

export type Progress = Pick<Stage, "artifact" | "omega" | "planningFailed" | "reportHash"> & {
  finished?: boolean; failure?: string; modelFailure?: string;
};

function environment(stage: Stage) {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "TMPDIR",
    "PLAYWRIGHT_BROWSERS_PATH", "OMEGA_HOME", "OMEGA_PROFILE", "OMEGA_OPENAI_MODEL", "TIRION_HOME"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (stage.kind === "sonar" && process.env.DAWNFORGE_SONAR_TOKEN) env.DAWNFORGE_SONAR_TOKEN = process.env.DAWNFORGE_SONAR_TOKEN;
  const windows = process.platform === "win32";
  const bins = windows ? ["C:\\Windows\\System32", "C:\\Program Files\\Git\\cmd",
    join(env.APPDATA!, "npm"), join(env.LOCALAPPDATA!, "Programs", "tirion")]
    : ["/usr/local/bin", "/usr/bin", "/bin", "/opt/homebrew/bin", join(env.HOME!, ".local", "bin")];
  env.PATH = [dirname(process.execPath), ...bins].join(delimiter);
  if (windows) env.NoDefaultCurrentDirectoryInExePath = "1";
  return env;
}

export async function launch(run: Run, stage: Stage) {
  const child = fork(new URL("./worker.ts", import.meta.url), [run.id, stage.attempts.at(-1)!], {
    execPath: process.execPath, execArgv: [], env: environment(stage), stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  return new Promise<string | undefined>(resolve => {
    let expired = false;
    const timer = setTimeout(() => { expired = true; child.kill("SIGKILL"); }, stage.kind === "sonar" ? 60_000 : isScan(stage.kind) ? 360_000 : 900_000);
    child.once("error", () => { clearTimeout(timer); resolve("worker error"); });
    child.once("exit", code => {
      clearTimeout(timer);
      resolve(expired ? "worker timeout" : code === 0 ? undefined : "worker exited unsuccessfully");
    });
  });
}

export async function progress(dir: ArtifactDirectory, stage: Stage): Promise<Progress> {
  const token = stage.attempts.at(-1);
  requireCheck(token && attemptPattern.test(token), "Invalid attempt ID");
  const path = dir.attempt(token);
  const bytes = path && await readFile(path, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  return bytes ? JSON.parse(bytes) : {};
}

async function collectScan(stage: Stage, artifact: string, root: string) {
  if (stage.kind === "game") {
    const dir = ArtifactDirectory.root(root).child(artifact);
    const { report, reportSha256 } = await readGame(dir);
    requireCheck(stage.useModel === (report.mode === "omega"), "Unexpected game execution mode");
    for (const f of report.findings) {
      requireCheck(f.reproduction === "verified" && hash("sha256", await readFile(dir.screenshot(f.screenshot))) === f.screenshotSha256,
        "Missing or changed game evidence");
    }
    stage.game = { outcome: report.outcome, mode: report.mode, requests: report.requests, actions: report.actions.length };
    stage.observations = report.findings.map(gameObservation);
    stage.reportHash = reportSha256;
    return;
  }
  const ui = stage.kind === "ui";
  requireCheck(scanPattern.test(artifact) && artifact.startsWith(ui ? "run-" : "resilience-"), "Invalid inspection location");
  const scan = ArtifactDirectory.root(root).child(artifact);
  const dir = scan.path();
  const path = scan.dashboardFile("inspection.json")!;
  const bytes = await readFile(path);
  const report = JSON.parse(bytes.toString("utf8"));
  const url = new URL(report.startUrl);
  requireCheck(url.protocol === "http:" && url.hostname === "127.0.0.1" && url.href === `${url.origin}/` &&
    !report.truncated && Number.isFinite(Date.parse(report.finishedAt)), "Incomplete Daybreak report");
  const reportHash = hash("sha256", bytes);
  if (ui) {
    requireCheck(report.scenario === "baseline", "Unexpected inspection scenario");
    uiControls(report);
  } else {
    bookingControls(report);
    requireCheck((await readEvidence(dir)).reportSha256 === reportHash, "Changed booking evidence");
  }
  const checked: UiReport | BookingReport = report;
  for (const page of checked.pages) {
    const files = "trace" in page ? [page.screenshot, page.beforeScreenshot, page.trace] : [page.screenshot];
    for (const file of files) {
      requireCheck(/^[\w-]+\.(png|zip)$/.test(file) && (await lstat(join(dir, file))).isFile(), "Missing capture");
    }
  }
  requireCheck(checked.findings.every(f => checked.pages.some(p => p.url === f.url && p.screenshot === f.screenshot)),
    "Unbound finding");
  stage.observations = checked.findings.map(observation);
  stage.reportHash = reportHash;
}

export async function checkedCandidate(stage: Stage, artifact: string): Promise<Candidate> {
  requireCheck(!isScan(stage.kind) && stage.kind !== "sonar" && repairPattern.test(artifact), "Invalid repair location");
  const dir = ArtifactDirectory.root().child(artifact).path();
  const { job, source, read } = await readJob(dir);
  const candidate = await read("candidate.json");
  requireCheck(job.target === stage.kind && source.run === stage.source && source.reportSha256 === stage.sourceHash &&
    (!stage.candidate || stage.candidate.patchSha256 === candidate.patchSha256), "Mismatched repair source or patch");
  await reviewCandidate(dir); // No approval argument. Recheck the complete Milestone 4 chain, including Git HEAD.
  const worker = await read("tirion.json");
  const delegation = await read("omega-delegation.json");
  return { target: stage.kind, directory: artifact, patchSha256: candidate.patchSha256, status: "pending",
    planTraceId: worker.planTraceId, traceId: delegation.traceId, callId: delegation.callId,
    workerId: worker.id, sessionId: worker.sessionId };
}

export async function collect(stage: Stage, result: Progress, root: string) {
  requireCheck(result.artifact, "No stage output");
  stage.artifact = result.artifact;
  if (stage.kind === "sonar") {
    requireCheck(!stage.useModel && scanId.test(result.artifact), "Invalid SonarQube inspection location");
    const bytes = readRecord(recordDir(dirname(root), result.artifact), "inspection.json")!;
    requireCheck(hash("sha256", bytes) === result.reportHash, "Changed SonarQube inspection evidence");
    stage.sonar = parseInspection(JSON.parse(bytes.toString("utf8")));
    stage.reportHash = result.reportHash;
  } else if (isScan(stage.kind)) {
    await collectScan(stage, result.artifact, root);
    stage.omega = result.omega;
  } else {
    stage.candidate = await checkedCandidate(stage, result.artifact);
  }
}
