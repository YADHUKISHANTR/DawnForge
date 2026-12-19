import { chromium, type Browser, type Page } from "playwright";
import { navigate } from "../network.ts";
import { requireCheck } from "../repair/worktree.ts";
import { objective } from "./site.ts";

const keys = { up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", pause: "p", restart: "r" } as const;
export type Action = keyof typeof keys;
export const actions = Object.keys(keys) as Action[];
export type Profile = "healthy" | "defective";
export function action(input: unknown): Action {
  requireCheck(typeof input === "string" && Object.hasOwn(keys, input), "Expected an approved Beacon Run action");
  return input as Action;
}
export const viewports = { desktop: { width: 1440, height: 960 }, tablet: { width: 768, height: 1024 }, mobile: { width: 390, height: 844 } };
export type Viewport = keyof typeof viewports;

export async function observe(page: Page) {
  return page.locator("main").evaluate(el => {
    const tiles = Array.from(el.querySelectorAll("#board .tile"));
    const symbols = ["player", "wall", "cell", "exit", "start"];
    return { board: Array.from({ length: 5 }, (_, y) => tiles.slice(y * 7, y * 7 + 7).map(tile =>
      "@#CES"[symbols.findIndex(kind => tile.classList.contains(kind))] ?? ".").join("")),
    position: tiles.findIndex(tile => tile.classList.contains("player")),
    score: Number(el.querySelector("#score")?.textContent), cells: Number(el.querySelector("#cells")?.textContent?.split(" /")[0]),
    phase: el.querySelector("#phase")?.textContent ?? "Unknown", status: el.querySelector("#message")?.textContent ?? "",
    overflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth) };
  });
}
export type State = Awaited<ReturnType<typeof observe>>;
export type Problem = { kind: string; expected: string; observed: string };

export function invariant(before: State, after: State, input?: Action): Problem[] {
  const issues: Problem[] = [];
  const issue = (kind: string, expected: string, observed: string) => issues.push({ kind, expected, observed });
  const tiles = after.board.join("");
  const onePlayer = tiles.length === 35 && after.position >= 0 && tiles.indexOf("@") === after.position && tiles.lastIndexOf("@") === after.position;
  if (!(onePlayer && Number.isInteger(after.cells) && after.cells >= 0 && after.cells <= 3 &&
      ["Playing", "Paused", "Complete"].includes(after.phase)) || after.phase === "Complete" && after.cells !== 3) {
    issue("game-state", "One player, 0–3 cells and a valid phase; completion requires all cells", `${after.position}, ${after.cells} cells, ${after.phase}`);
  }
  if (input === "restart" && (after.cells !== 0 || after.score !== 0 || after.position !== 8 || after.phase !== "Playing")) {
    issue("game-restart", "Start tile, 0 cells, score 0, playing", `${after.cells} cells, score ${after.score}, ${after.phase}, tile ${after.position}`);
  }
  if (after.score !== after.cells * 100) {
    issue("game-score", `Score ${after.cells * 100} for ${after.cells} unique cells`, `Score ${after.score} with ${after.cells} unique cells`);
  }
  const progressChanged = after.position !== before.position || after.cells !== before.cells || after.score !== before.score;
  if (input === "pause" && (progressChanged || after.phase !== (before.phase === "Paused" ? "Playing" : before.phase === "Complete" ? "Complete" : "Paused")) ||
      input && input !== "pause" && input !== "restart" && before.phase === "Paused" && (progressChanged || after.phase !== "Paused")) {
    issue("game-pause", "Pause/resume preserves progress; movement while paused has no effect", `Phase ${after.phase}; progress ${progressChanged ? "changed" : "unchanged"}`);
  }
  if (after.overflow) issue("game-layout", "Board and controls fit the viewport", `${after.overflow} px document overflow`);
  return issues;
}

export async function openBoard(browser: Browser, base: string, profile: Profile, viewport: Viewport = "desktop") {
  const context = await browser.newContext({ viewport: viewports[viewport], serviceWorkers: "block", hasTouch: viewport === "mobile" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    const faults = new Set<string>();
    page.on("pageerror", () => faults.add("Uncaught page exception"));
    page.on("requestfailed", () => faults.add("A game resource request failed"));
    page.on("response", res => { if (res.status() >= 400) faults.add(`Game resource returned HTTP ${res.status()}`); });
    const url = new URL(base);
    url.searchParams.set("profile", profile);
    const visit = await navigate(page, url, { name: "beacon" });
    requireCheck(visit.status === 200 && !visit.blocked && page.url() === url.href, "Beacon Run navigation failed");
    return { page, context, url: url.href, faults, async act(input: Action, touch = false) {
      const approved = action(input);
      requireCheck(page.url() === url.href, "Game left the authorized local board");
      if (touch && viewport === "mobile") await page.locator(`[data-action="${approved}"]`).tap();
      else await page.keyboard.press(keys[approved]);
      return observe(page);
    } };
  } catch (error) { await context.close(); throw error; }
}

export const gameObjective = objective;
export const launchBrowser = () => chromium.launch({ timeout: 15_000 });

// Local coverage, not supplied to the model. Includes a wall, pause/resume, repeat visit and restart.
export const probes: Action[] = ["up", "right", "pause", "left", "pause", "left", "right", "restart"];
export async function replay(browser: Browser, url: string, profile: Profile, inputs: readonly Action[], viewport: Viewport = "desktop") {
  requireCheck(inputs.length <= 40, "Replay exceeds the action limit");
  const board = await openBoard(browser, url, profile, viewport);
  try {
    let state = await observe(board.page);
    const initial = state;
    const issues = invariant(state, state);
    for (const input of inputs) {
      const next = await board.act(input, viewport === "mobile");
      issues.push(...invariant(state, next, input));
      state = next;
    }
    for (const observed of board.faults) issues.push({ kind: "game-runtime", expected: "No page exceptions or failed resources", observed });
    return { initial, state, issues, image: await board.page.screenshot({ fullPage: true, animations: "disabled", timeout: 8_000 }) };
  } finally { await board.context.close(); }
}
