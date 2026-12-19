import { hash } from "node:crypto";
import { gameEvidence } from "../game/evidence.ts";
import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { viewports, type Inspection } from "../engine.ts";
import { scenarios } from "../resilience/faults.ts";
import type { inspectResilience } from "../resilience/engine.ts";
import { readEvidence, savedRun } from "../resilience/evidence.ts";
import { requireCheck, type Target } from "./worktree.ts";

export type UiReport = Inspection["report"];
export type BookingReport = Awaited<ReturnType<typeof inspectResilience>>["report"];
export type BookingCase = BookingReport["pages"][number];

export function isOverflow(f: UiReport["findings"][number]) {
  return f.kind === "overflow" && f.selector === "#distance" && f.viewport.name === "mobile" &&
    f.viewport.width === 390 && f.viewport.height === 844 && new URL(f.url).pathname === "/walks";
}

export function isDuplicate(f: BookingReport["findings"][number]) {
  return f.kind === "duplicate-submission" && f.scenario === "lost-response" && f.profile === "defective";
}

export function checkRetry(row: BookingCase, directory: string, expected: 1 | 2) {
  const [first, retry] = row.attempts;
  requireCheck(row.attempts.length === 2 && first.upstreamStatus === 201 && first.failure && !first.status &&
    first.finishedAt && first.injection === "reset-after-commit" && retry.upstreamStatus === retry.status && !retry.failure &&
    first.committedBeforeDrop === row.records[0]?.id && first.intent === retry.intent && retry.finishedAt &&
    (expected === 1 ? retry.status === 200 && first.requestKey === retry.requestKey
      : retry.status === 201 && first.requestKey !== retry.requestKey), "Lost-response retry evidence mismatch");
  const db = new DatabaseSync(join(directory, "bookings.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT * FROM bookings WHERE intent = ? ORDER BY id").all(first.intent);
    requireCheck(rows.length === expected && JSON.stringify(rows) === JSON.stringify(row.records) &&
      rows[0].requestKey === first.requestKey && rows.at(-1)!.requestKey === retry.requestKey &&
      rows.every(r => r.name === row.before.name && r.seats === row.before.seats) && !row.timedOut && !row.after.busy &&
      row.after.confirmation === `Booking #${rows.at(-1)!.id} · ${row.before.name} · ${row.before.seats} places`,
    "Database count or confirmation does not match the inspection");
    return { attempts: row.attempts.length, recordedIds: rows.map(r => Number(r.id)), retryStatus: retry.status,
      sameKey: first.requestKey === retry.requestKey, confirmation: row.after.confirmation };
  } finally { db.close(); }
}

async function attachment(directory: string, file: string, magic: string) {
  requireCheck(/^[\w-]+\.(png|zip)$/.test(file) && (await lstat(join(directory, file))).isFile(), "Unsafe attachment");
  const bytes = await readFile(join(directory, file));
  requireCheck(bytes.toString("hex", 0, magic.length / 2) === magic, "Invalid evidence file");
  return { file, sha256: hash("sha256", bytes) };
}

// Pin the locale and break ties between distinct strings that collate equally.
function compareEvidence(a: string, b: string) {
  const order = a.localeCompare(b, "en");
  if (order !== 0 || a === b) return order;
  return a < b ? -1 : 1;
}

// Compare stable identities, not sequential IDs, dynamic ports, request keys or timestamps.
export function uiControls(report: UiReport) {
  const pages = report.pages.map(p => `${new URL(p.url).pathname}:${p.viewport.name}:${p.status}`).sort(compareEvidence);
  const expected = viewports.flatMap(v => ["/", "/walks", "/pack", "/trail-map"].map(path =>
    `${path}:${v.name}:${path === "/trail-map" ? 404 : 200}`)).sort(compareEvidence);
  requireCheck(!report.truncated && JSON.stringify(pages) === JSON.stringify(expected) &&
    report.pages.every(p => !p.blocked && p.url === p.resolvedUrl && new URL(p.url).origin === new URL(report.startUrl).origin),
  "Incomplete demo crawl");
  return report.findings.filter(f => !isOverflow(f)).map(f =>
    [new URL(f.url).pathname, f.viewport.name, f.kind, f.selector, f.rule, f.severity].join(":")).sort(compareEvidence);
}

export function bookingControls(report: BookingReport) {
  const cases = new Set(report.pages.map(p => `${p.scenario}:${p.profile}`));
  requireCheck(report.pages.length === Object.keys(scenarios).length * 2 && Object.keys(scenarios).every(s =>
    cases.has(`${s}:healthy`) && cases.has(`${s}:defective`)), "Incomplete booking matrix");
  return report.findings.filter(f => !isDuplicate(f)).map(f =>
    [f.scenario, f.profile, f.kind, f.selector, f.severity].join(":")).sort(compareEvidence);
}

export function loadFinding(target: "overflow" | "duplicate", input: string, root?: string): ReturnType<typeof daybreakFinding>;
export function loadFinding(target: Target, input: string, root?: string): ReturnType<typeof daybreakFinding> | ReturnType<typeof gameEvidence>;
export function loadFinding(target: Target, input: string, root = ".") {
  return target === "beacon" ? gameEvidence(input, root) : daybreakFinding(target, input, root);
}

async function daybreakFinding(target: "overflow" | "duplicate", input: string, root = ".") {
  const directory = resolve(input);
  const artifacts = resolve(root, "artifacts");
  requireCheck(dirname(directory) === artifacts && (await lstat(artifacts)).isDirectory() && (await lstat(directory)).isDirectory() &&
    (await lstat(join(directory, "inspection.json"))).isFile(), "Expected a local inspection directory");
  const bytes = await readFile(join(directory, "inspection.json"));
  const report = JSON.parse(bytes.toString("utf8"));
  const start = new URL(report.startUrl);
  requireCheck(report.truncated === false && Number.isFinite(Date.parse(report.finishedAt)) &&
    start.protocol === "http:" && start.hostname === "127.0.0.1" && start.href === `${start.origin}/`,
  "Expected complete local demo evidence");
  const source = { run: basename(directory), reportSha256: hash("sha256", bytes) };
  if (target === "overflow") {
    const ui: UiReport = report;
    const matches = ui.findings.filter(isOverflow);
    requireCheck(/^run-[\w-]+$/.test(source.run) && ui.scenario === "baseline" && matches.length === 1,
      "Expected a verified mobile overflow");
    const finding = matches[0];
    requireCheck(/^F[1-9]\d*$/.test(finding.id) && finding.url === `${start.origin}/walks` &&
      ui.pages.some(p => p.screenshot === finding.screenshot && p.status === 200 &&
      p.viewport.name === "mobile" && p.url === finding.url && !p.blocked), "Missing mobile page");
    return { ...source, finding, controls: uiControls(ui), screenshot: await attachment(directory, finding.screenshot, "89504e470d0a1a0a") };
  }
  await savedRun(directory, artifacts);
  requireCheck((await readEvidence(directory)).reportSha256 === source.reportSha256, "Evidence changed while loading");
  const booking: BookingReport = report;
  const matches = booking.findings.filter(isDuplicate);
  const row = booking.pages.find(p => p.scenario === "lost-response" && p.profile === "defective");
  requireCheck(matches.length === 1 && row && row.trace === matches[0].trace && row.screenshot === matches[0].screenshot &&
    (await lstat(join(directory, "bookings.sqlite"))).isFile(), "Missing duplicate booking evidence");
  requireCheck(row.url === `${start.origin}/book?mode=defective` && row.url === matches[0].url, "Unexpected booking URL");
  return { ...source, finding: matches[0], controls: bookingControls(booking), retry: checkRetry(row, directory, 2),
    databaseSha256: hash("sha256", await readFile(join(directory, "bookings.sqlite"))),
    screenshot: await attachment(directory, row.screenshot, "89504e470d0a1a0a"),
    trace: await attachment(directory, row.trace, "504b0304") };
}

export type Evidence = Awaited<ReturnType<typeof loadFinding>>;
