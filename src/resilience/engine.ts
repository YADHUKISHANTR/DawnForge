import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, errors, type Browser, type Page } from "playwright";
import { checkBooking, type Display } from "./checks.ts";
import { deadlineMs, scenarios, startTarget, type Profile, type Scenario } from "./faults.ts";

const viewport = { name: "desktop", width: 1440, height: 900 };
const now = () => new Date().toISOString();

async function display(page: Page): Promise<Display> {
  return page.evaluate(() => ({
    name: document.querySelector<HTMLInputElement>("#guest")!.value,
    seats: document.querySelector<HTMLInputElement>("#places")!.valueAsNumber,
    busy: document.querySelector("#booking")!.getAttribute("aria-busy") === "true",
    disabled: document.querySelector<HTMLButtonElement>("#booking button")!.disabled,
    status: document.querySelector<HTMLElement>("#status")!.innerText,
    confirmation: document.querySelector<HTMLElement>("#confirmation")!.innerText,
  }));
}

async function exercise(browser: Browser, target: Awaited<ReturnType<typeof startTarget>>,
                        directory: string, scenario: Scenario, profile: Profile, bookingScript?: Buffer) {
  const prefix = `${scenario}-${profile}`;
  const trace = `${prefix}.zip`;
  const beforeScreenshot = `${prefix}-before.png`;
  const screenshot = `${prefix}.png`;
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height }, serviceWorkers: "block",
  });
  try {
    await context.tracing.start({ screenshots: true, snapshots: true });
    const page = await context.newPage();
    page.setDefaultTimeout(7_000);
    const network = await target.attach(page, scenario, profile);
    // A repair may substitute only the browser asset, never the server, fault injector or checks.
    if (bookingScript) await page.route(new URL("/booking.js", network.url).href, route =>
      route.fulfill({ contentType: "text/javascript", body: bookingScript }));
    const countBefore = target.records().length;
    const response = await page.goto(network.url);
    if (!response?.ok()) throw new Error(`Could not load ${prefix}`);
    await page.locator("#guest").fill("Trail Tester");
    await page.locator("#places").fill("2");
    const before = await display(page);
    await page.screenshot({ path: join(directory, beforeScreenshot), fullPage: true });

    let offlineAt: string | undefined;
    let onlineAt: string | undefined;
    if (scenario === "offline") {
      await context.setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      offlineAt = now();
    }
    await page.getByRole("button", { name: "Reserve places" }).click();
    if (scenario === "offline") {
      await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Waiting for connection…");
      await context.setOffline(false);
      await page.waitForFunction(() => navigator.onLine);
      const reachable = await page.evaluate(async () => (await fetch("/style.css", { cache: "no-store" })).ok);
      if (!reachable) throw new Error("Reconnect could not be verified");
      onlineAt = now();
    }

    // A delayed response is not a frozen UI. Apply the UI deadline only after transport settles.
    const settled = () => network.attempts().every(call => call.finishedAt);
    await page.waitForFunction(() => document.querySelector("#status")?.textContent !== "Ready to book.");
    const started = Date.now();
    while (!network.attempts().length || !settled()) {
      if (Date.now() - started > 7_000) throw new Error(`Unsettled network in ${prefix}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    let timedOut = false;
    try {
      await page.waitForFunction(() => document.querySelector("#booking")?.getAttribute("aria-busy") === "false" &&
        (document.querySelector("#confirmation")?.textContent || !document.querySelector<HTMLButtonElement>("#booking button")?.disabled),
        undefined, { timeout: deadlineMs });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      timedOut = true;
    }
    const after = await display(page);
    await page.screenshot({ path: join(directory, screenshot), fullPage: true });
    const attempts = network.attempts();
    const first = attempts[0];
    if (!settled() || (scenario === "offline" && !first.failure) ||
        (scenario === "lost-response" && (!first.committedBeforeDrop || !first.failure)) ||
        (scenario === "http-500" && first.status !== 500) || (scenario === "slow" && !first.heldMs) ||
        (scenario === "interruption" && !first.failure) ||
        (scenario === "failed-request" && attempts.some(a => !a.failure))) {
      throw new Error(`Incomplete fault evidence for ${prefix}`);
    }
    const records = target.records().slice(countBefore);
    return {
      url: network.url, resolvedUrl: page.url(), viewport, status: response.status(), blocked: false,
      profile, scenario, before, after, beforeScreenshot, screenshot, trace, capturedAt: now(),
      attempts, records, offlineAt, onlineAt, reconnected: !!onlineAt, timedOut,
    };
  } finally {
    try { await context.tracing.stop({ path: join(directory, trace) }); }
    finally { await context.close(); }
  }
}

export async function inspectResilience(root = "artifacts", bookingScript?: Buffer, onDirectory?: (directory: string) => void) {
  const startedAt = now();
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "resilience-"));
  onDirectory?.(directory);
  const target = await startTarget(join(directory, "bookings.sqlite"));
  const pages = [];
  try {
    const browser = await chromium.launch();
    try {
      for (const scenario of Object.keys(scenarios) as Scenario[]) {
        for (const profile of ["healthy", "defective"] as const) {
          pages.push(await exercise(browser, target, directory, scenario, profile, bookingScript));
        }
      }
    } finally { await browser.close(); }
  } finally { await target.close(); }

  let sequence = 0;
  const findings = pages.flatMap(page => checkBooking(page).map(defect => ({
    id: `F${++sequence}`, ...defect, detail: defect.actual, timestamp: page.capturedAt,
    url: page.url, viewport, screenshot: page.screenshot, trace: page.trace,
    profile: page.profile, scenario: page.scenario,
    steps: [
      `Open ${page.url} at ${viewport.width}×${viewport.height} in Chromium.`,
      `Enter '${page.before.name}', ${page.before.seats} places. Click Reserve places once under this condition:`,
      scenarios[page.scenario], `Compare ${defect.selector} against bookings.sqlite for intent ${page.attempts[0].intent}.`,
    ],
  })));
  const report = {
    startUrl: target.url, scenario: "resilience", startedAt, finishedAt: now(), truncated: false, pages, findings,
  };
  await writeFile(join(directory, "inspection.json"), JSON.stringify(report, null, 2) + "\n");
  return { directory, report };
}
