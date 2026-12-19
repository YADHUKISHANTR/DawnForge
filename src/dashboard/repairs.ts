import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { reviewCandidate } from "../repair/apply.ts";
import { readJob } from "../repair/candidate.ts";
import { checkRetry, type BookingCase } from "../repair/evidence.ts";
import { git, requireCheck, save } from "../repair/worktree.ts";
import { bytes, capture, digest, folder, ids, inspection, optional, optionalBytes, repairPattern, scanPattern } from "./artifacts.ts";

function files(id: string) {
  requireCheck(repairPattern.test(id), "Invalid repair ID");
  const dir = folder(id);
  const read = (name: string) => optional(dir, `${name}.json`);
  const source = read("source");
  const candidate = read("candidate");
  const verified = read("verification");
  const failure = read("failure");
  const applied = read("applied");
  const rejected = read("rejected");
  const patch = optionalBytes(dir, "candidate.patch");
  return { dir, read, source, candidate, verified, failure, applied, rejected, patch };
}

type Files = ReturnType<typeof files>;

const checkout = () => ({ head: git(".", "rev-parse", "HEAD").trim(), branch: git(".", "rev-parse", "--abbrev-ref", "HEAD").trim() });
const stale = (reason: string) => ({ status: "stale", staleReason: reason });

async function applicability(f: Files, { head, branch }: ReturnType<typeof checkout>): Promise<{ status: string; staleReason?: string }> {
  if (f.failure || f.verified?.passed === false) return { status: "failed" };
  if (!f.candidate) return { status: "incomplete" };
  if (!f.patch || digest(f.patch) !== f.candidate.patchSha256 || f.verified?.patchSha256 !== f.candidate.patchSha256) return stale("patch");
  if (f.applied?.patchSha256 === f.candidate.patchSha256) return { status: "applied" };
  if (f.rejected?.patchSha256 === f.candidate.patchSha256) return { status: "rejected" };
  if (f.read("approval")) return stale("approval");
  if (f.source?.job?.originalSha !== head || f.source.job.branch !== branch) return stale("checkout");
  try {
    const { source } = await readJob(f.dir.path());
    requireCheck(scanPattern.test(source.run) && scanPattern.test(f.verified.observations.run), "Invalid inspection");
    folder(source.run);
    f.dir.child(f.verified.observations.run);
    for (const name of ["omega-plan", "tirion", "omega-delegation"]) f.read(name);
    await reviewCandidate(f.dir.path());
    return { status: "pending" };
  } catch { return stale("preflight"); }
}

function basic(id: string, f: Files, status: string) {
  return { id, status, target: f.source.job.target, file: f.source.job.file, base: f.source.job.originalSha,
    date: f.source.startedAt, digest: f.candidate?.patchSha256 ?? f.verified?.patchSha256,
    passed: f.verified?.passed === true, sourceRun: f.source.source.run, finding: f.source.source.finding.kind, severity: f.source.source.finding.severity };
}

export async function repairs() {
  const base = checkout();
  const rows = [];
  for (const id of ids(repairPattern)) {
    try {
      const f = files(id);
      rows.push(basic(id, f, (await applicability(f, base)).status));
    } catch { rows.push({ id, status: "failed", date: "", unreadable: true }); }
  }
  return rows.sort((a, b) => String(b.date).localeCompare(String(a.date), "en"));
}

type RepairOutcome = {
  game?: { observed: string; inputs: string[] };
  bookings?: { profile: string; records: number; status: number; attempts: number; sameKey: boolean }[];
  layout?: { viewport: number; height: number; left: number; right: number; pageWidth?: number; visible?: boolean; clipped?: boolean };
};

// Project historical evidence independently of the current checkout. Do not infer missing measurements.
function outcome(id: string, f: Files, side: "before" | "after"): RepairOutcome | undefined {
  try {
    const source = f.source.source;
    const check = f.verified?.observations;
    const before = side === "before";
    const name = before ? source.run : check?.run;
    requireCheck(typeof name === "string" && scanPattern.test(name), "Missing comparison inspection");
    if (f.candidate) {
      for (const file of ["source.json", ...(before ? [] : ["verification.json"])]) {
        requireCheck(f.candidate.receipts?.[file] === digest(bytes(f.dir, file)), "Changed comparison receipt");
      }
    }
    const dir = before ? folder(name) : folder(id, name);
    if (f.source.job.target === "beacon") {
      const raw = bytes(dir, "inspection.json");
      requireCheck(digest(raw) === (before ? source.reportSha256 : check.inspectionSha256), "Changed game report");
      const recorded = before ? source.finding : JSON.parse(raw.toString("utf8"));
      return { game: { observed: before ? recorded.detail : `Score ${recorded.after.score} with ${recorded.after.cells} unique cells`, inputs: recorded.inputs } };
    }
    const report = inspection(dir, before ? source.reportSha256 : check.inspectionSha256);
    if (f.source.job.target === "duplicate") {
      dir.sqlite("bookings");
      if (before) requireCheck(digest(bytes(dir, "bookings.sqlite")) === source.databaseSha256, "Changed baseline database");
      const bookings = report.pages.filter((p): p is BookingCase => "profile" in p && p.scenario === "lost-response").map(p => {
        const saved = before ? p.profile === source.finding.profile && source.retry :
          check.retries?.find((r: { profile: string }) => r.profile === p.profile);
        const expected = before && p.profile === source.finding.profile ? 2 : 1;
        const retry = checkRetry(p, dir.path(), expected);
        requireCheck(typeof retry.retryStatus === "number", "Missing retry status");
        if (saved) requireCheck(isDeepStrictEqual(retry, Object.fromEntries(Object.entries(saved).filter(([key]) => key !== "profile"))),
          "Changed retry observations");
        return { profile: p.profile, records: retry.recordedIds.length, status: retry.retryStatus, attempts: retry.attempts, sameKey: retry.sameKey };
      });
      requireCheck(bookings.length === 2, "Missing lost-response cases");
      return { bookings };
    }
    requireCheck(f.source.job.target === "overflow", "Unknown comparison target");
    if (before) {
      const finding = report.findings.find(item => item.id === source.finding.id);
      requireCheck(finding && isDeepStrictEqual(finding, source.finding), "Changed overflow finding");
      // Earlier scans persisted rounded horizontal bounds in the finding text, not as structured geometry.
      const bounds = /^Horizontal bounds (-?\d+)…(-?\d+)px exceed the (\d+)px viewport\.$/.exec(finding.detail);
      if (!bounds || Number(bounds[3]) !== finding.viewport.width) return;
      return { layout: { viewport: finding.viewport.width, height: finding.viewport.height, left: Number(bounds[1]), right: Number(bounds[2]) } };
    }
    const g = check.geometry;
    const page = report.pages.find(p => p.viewport.name === source.finding.viewport.name &&
      new URL(p.url).pathname === new URL(source.finding.url).pathname);
    if (!page || !g || page.viewport.width !== g.viewport || ![g.left, g.right, g.pageWidth].every(Number.isFinite)) return;
    return { layout: { viewport: g.viewport, height: page.viewport.height, left: g.left, right: g.right,
      pageWidth: g.pageWidth, visible: g.visible, clipped: g.clipped } };
  } catch { return; }
}

export function comparison(id: string, side: string) {
  const { source, verified } = files(id);
  const before = source.source;
  const after = verified?.observations;
  if (side === "before") {
    requireCheck(scanPattern.test(before.run), "Invalid source");
    return capture(folder(before.run), before.screenshot.file, before.screenshot.sha256);
  }
  requireCheck(side === "after" && after && scanPattern.test(after.run), "Invalid verification");
  const dir = folder(id, after.run);
  if (source.job.target === "beacon") {
    const raw = bytes(dir, "inspection.json");
    requireCheck(digest(raw) === after.inspectionSha256, "Changed game verification");
    const result = JSON.parse(raw.toString("utf8"));
    requireCheck(/^[a-f0-9]{64}$/.test(result.screenshotSha256), "Missing verified game screenshot");
    return capture(dir, result.screenshot, result.screenshotSha256);
  }
  const report = inspection(dir, after.inspectionSha256);
  const page = report.pages.find(p => "profile" in p
    ? p.profile === before.finding.profile && p.scenario === before.finding.scenario
    : p.viewport.name === before.finding.viewport.name && new URL(p.url).pathname === new URL(before.finding.url).pathname);
  requireCheck(page, "No corresponding page");
  return capture(dir, page.screenshot);
}

export function reviewer() {
  const tickets = new Map<string, { digest: string; token: string; expires: number }>();
  async function review(id: string) {
    const f = files(id);
    const { status, staleReason } = await applicability(f, checkout());
    const plan = f.read("omega-plan");
    const delegation = f.read("omega-delegation");
    const worker = f.read("tirion");
    const info = basic(id, f, status);
    const check = f.verified?.observations;
    const token = status === "pending" ? randomUUID() : undefined;
    if (token) tickets.set(id, { token, digest: info.digest, expires: Date.now() + 900_000 });
    const patchChanged = !!(f.patch && info.digest && digest(f.patch) !== info.digest);
    return { ...info, token, staleReason, patchChanged, diff: patchChanged ? undefined : f.patch?.toString("utf8"), impact: f.source.source.finding.detail,
      comparison: { before: outcome(id, f, "before"), after: outcome(id, f, "after") },
      diagnosis: plan?.rationale, planTrace: plan?.traceId, delegationTrace: delegation?.traceId,
      worker: worker?.id, session: worker?.sessionId, outcome: worker?.outcome, phase: f.failure?.phase,
      verification: f.verified && { passed: f.verified.passed, pages: check?.pages, run: check?.run, finishedAt: f.verified.finishedAt },
      appliedAt: f.applied?.appliedAt, rejectedAt: f.rejected?.rejectedAt };
  }
  async function decide(id: string, action: string, sha: string, token: string) {
    const ticket = tickets.get(id);
    requireCheck(ticket && ticket.expires > Date.now() && ticket.token === token && ticket.digest === sha &&
      /^[a-f0-9]{64}$/.test(sha), "Review expired or mismatched");
    tickets.delete(id);
    const f = files(id);
    requireCheck(f.patch && digest(f.patch) === sha && (await applicability(f, checkout())).status === "pending",
      "Stale repair");
    if (action === "reject") await save(f.dir.path(), "rejected.json", { patchSha256: sha, rejectedAt: new Date().toISOString() });
    else {
      requireCheck(action === "apply", "Unknown decision");
      await reviewCandidate(f.dir.path(), sha);
    }
  }
  return { review, decide };
}
