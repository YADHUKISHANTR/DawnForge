import { hash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { gameEvidence } from "./evidence.ts";
import { launchBrowser, probes, replay, type Action } from "./replay.ts";
import { startGame } from "./site.ts";
import { requireCheck, save } from "../repair/worktree.ts";

// Independent tests invoke browser controls only; never import the candidate into Node.
const finish: Action[] = ["right", "left", "down", "down", "right", "right", "right", "right", "up", "up"];
export async function verifyGame(root: string, bytes: Buffer, evidence: Awaited<ReturnType<typeof gameEvidence>>) {
  const baseline = await startGame();
  try {
    const candidate = await startGame(bytes);
    try {
      const browser = await launchBrowser();
      try {
        const { inputs, viewport, kind } = evidence.finding;
        const original = await replay(browser, baseline.url, "defective", inputs, viewport.name);
        const healthy = await replay(browser, baseline.url, "healthy", inputs, viewport.name);
        const fixed = await replay(browser, candidate.url, "defective", inputs, viewport.name);
        // The source sequence may end in another deliberate defect; compare the unrelated findings separately.
        const kinds = (result: typeof fixed) => [...new Set(result.issues.map(f => f.kind))].sort((a, b) => a.localeCompare(b, "en"));
        const controls = kinds(original).filter(k => k !== kind);
        requireCheck(kinds(original).includes(kind) && !healthy.issues.length && !kinds(fixed).includes(kind) &&
          isDeepStrictEqual(kinds(fixed), controls), "Game defect remains or its control failed");
        let pages = 3;
        const controlRuns = [];
        for (const profile of ["healthy", "defective"] as const) {
          for (const [name, sequence] of [["completion", finish], ["pause/restart", probes]] as const) {
            const before = await replay(browser, baseline.url, profile, sequence, "mobile");
            const after = await replay(browser, candidate.url, profile, sequence, "mobile");
            requireCheck(isDeepStrictEqual(kinds(after), kinds(before).filter(k => k !== kind)) &&
              isDeepStrictEqual({ ...after.state, score: 0 }, { ...before.state, score: 0 }) &&
              (name !== "completion" || after.state.phase === "Complete" && after.state.score === 300), "Game regression or changed unrelated defect");
            pages += 2;
            controlRuns.push({ profile, name, phase: after.state.phase, score: after.state.score, cells: after.state.cells, issues: kinds(after) });
          }
        }
        const dir = await mkdtemp(join(root, "game-"));
        const screenshot = "candidate.png";
        const screenshotSha256 = hash("sha256", fixed.image);
        const observations = { pages, resolved: true, run: basename(dir), screenshot, screenshotSha256, before: original.state, after: fixed.state,
          healthy: healthy.state, inputs, controls: controlRuns };
        await writeFile(join(dir, screenshot), fixed.image, { flag: "wx" });
        await save(dir, "inspection.json", observations);
        return observations;
      } finally { await browser.close(); }
    } finally { await candidate.close(); }
  } finally { await baseline.close(); }
}
