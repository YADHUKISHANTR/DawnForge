import { hash } from "node:crypto";
import { verifyGame } from "../game/verify.ts";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium, type Page } from "playwright";
import { startDemo } from "../../demo/site.ts";
import { inspectSite, viewports } from "../engine.ts";
import { navigate } from "../network.ts";
import { inspectResilience } from "../resilience/engine.ts";
import { bookingControls, checkRetry, isDuplicate, isOverflow, loadFinding, uiControls, type Evidence } from "./evidence.ts";
import { candidateDiff, RepairError, requireCheck, save, type Job } from "./worktree.ts";

// Run the host's trusted inspectors. Only candidate bytes go into Chromium, never Node imports from the worker.
async function inspectOverflow(root: string, css: Buffer) {
  const demo = await startDemo();
  const install = (page: Page) => page.route(`${demo.url}style.css`, route =>
    route.fulfill({ contentType: "text/css", body: css }));
  try {
    const { report, directory } = await inspectSite(demo.url, root, {
      name: "repair-overflow", configure: async context => { await install(context.pages()[0]); },
    });
    const browser = await chromium.launch();
    try {
      const viewport = viewports.find(v => v.name === "mobile")!;
      const page = await browser.newPage({ viewport, serviceWorkers: "block" });
      await install(page);
      const visit = await navigate(page, new URL("walks", demo.url), { name: "repair-geometry" });
      requireCheck(visit.status === 200 && !visit.blocked, "Could not measure the walk page");
      const geometry = await page.locator("#distance").evaluate(async el => {
        await document.fonts.ready;
        const { left, right, height } = el.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        return { left, right, height, viewport: document.documentElement.clientWidth,
          pageWidth: document.documentElement.scrollWidth, visible: el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
          textWidth: text.width, textLeft: text.left, textRight: text.right,
          clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 };
      });
      const g = geometry;
      const fits = g.visible && !g.clipped && g.height > 0 && g.textWidth > 0 && g.viewport === viewport.width &&
        g.pageWidth <= g.viewport && g.left >= 0 && g.right <= g.viewport && g.textLeft >= g.left && g.textRight <= g.right;
      return { directory, pages: report.pages.length, controls: uiControls(report), geometry,
        resolved: fits && !report.findings.some(isOverflow) };
    } finally { await browser.close(); }
  } finally { await demo.close(); }
}

async function inspectDuplicate(root: string, script: Buffer) {
  const { report, directory } = await inspectResilience(root, script);
  const controls = bookingControls(report);
  const lost = report.pages.filter(p => p.scenario === "lost-response");
  const retries = lost.map(row => ({ profile: row.profile, ...checkRetry(row, directory, 1) }));
  return { directory, pages: report.pages.length, controls, retries,
    resolved: !report.findings.some(isDuplicate) && report.findings.every(f => f.profile === "defective") };
}

export async function checkSource(job: Job, source: Evidence) {
  const current = await loadFinding(job.target, join(job.root, "artifacts", source.run), job.root);
  requireCheck(isDeepStrictEqual(current, source), "Original inspection evidence changed");
}

export async function verifyCandidate(job: Job, source: Evidence) {
  const { diff, ...fingerprints } = await candidateDiff(job);
  await writeFile(join(job.directory, "candidate.patch"), diff, { flag: "wx" });
  const startedAt = new Date().toISOString();
  const binding = { ...fingerprints, startedAt, originalSha: job.originalSha, reportSha256: source.reportSha256 };
  let observations;
  try {
    const bytes = await readFile(join(job.tree, job.file));
    requireCheck(hash("sha256", bytes) === fingerprints.fileSha256, "Candidate changed before verification");
    if (job.target === "beacon") {
      requireCheck("game" in source, "Expected Beacon Run evidence");
      const result = await verifyGame(job.directory, bytes, source);
      observations = { ...result, inspectionSha256: hash("sha256", await readFile(join(job.directory, result.run, "inspection.json"))) };
    } else {
      requireCheck(!("game" in source), "Expected Daybreak evidence");
      const { directory, ...checks } = job.target === "overflow"
        ? await inspectOverflow(job.directory, bytes) : await inspectDuplicate(job.directory, bytes);
      observations = { ...checks, run: basename(directory),
        inspectionSha256: hash("sha256", await readFile(join(directory, "inspection.json"))) };
      requireCheck(checks.resolved, "Target defect remains or its control failed");
      requireCheck(isDeepStrictEqual(checks.controls, source.controls), "Unrelated findings changed");
    }
    await checkSource(job, source);
    requireCheck(isDeepStrictEqual(await candidateDiff(job), { diff, ...fingerprints }), "Candidate changed during verification");
  } catch (error) {
    await save(job.directory, "verification.json", { ...binding, observations, passed: false,
      finishedAt: new Date().toISOString(), reason: error instanceof RepairError ? error.message : "Inspection failed" });
    throw error;
  }
  const verification = { ...binding, observations, passed: true, finishedAt: new Date().toISOString() };
  await save(job.directory, "verification.json", verification);
  return verification;
}
