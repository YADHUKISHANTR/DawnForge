import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright";
import { startDashboard } from "../src/dashboard/server.ts";
import { launchBrowser, viewports } from "../src/game/replay.ts";

const id = process.argv[2];
assert(/^game-[a-zA-Z0-9]{6}$/.test(id ?? ""), " pass a recorded game ID");
const folder = await mkdtemp(join("artifacts", "beacon-capture-"));
const server = await startDashboard();
try {
  const browser = await launchBrowser();
  try {
    for (const [name, viewport] of Object.entries(viewports)) {
      const context = await browser.newContext({ viewport, serviceWorkers: "block", hasTouch: name === "mobile" });
      try {
        const page = await context.newPage();
        await page.goto(server.url);
        await page.getByRole("button", { name: "Game Playtester" }).click();
        await page.getByLabel("Game episode").selectOption(id);
        await page.getByRole("img", { name: "Recorded Beacon Run board and controls" }).waitFor();
        await capture(page, `${name}-playtester`);
        const href = await page.getByRole("link", { name: /Open playable Beacon Run/ }).getAttribute("href");
        assert(href && new URL(href).hostname === "127.0.0.1" && new URL(href).origin !== new URL(server.url).origin);
        await page.goto(href);
        await page.getByRole("img", { name: /Relay map, 7 columns/ }).waitFor();
        await capture(page, `${name}-beacon-run`);
      } finally { await context.close(); }
    }
    console.log(`Screenshots: ${folder}`);
  } finally { await browser.close(); }
} finally { await server.close(); }

async function capture(page: Page, name: string) {
  const audit = await new AxeBuilder({ page }).analyze();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  console.log(`${name}: ${audit.violations.length} axe violations, ${overflow}px horizontal overflow`);
  assert.deepEqual(audit.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })), []);
  assert(overflow <= 0);
  await page.screenshot({ path: join(folder, `${name}.png`), fullPage: true, animations: "disabled" });
}
