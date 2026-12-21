import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { accessibility, readDocument, type Issue } from "./checks.ts";
import { inScope, localTarget, navigate, type NetworkScenario } from "./network.ts";

export const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 390, height: 844 },
] as const;
type Viewport = typeof viewports[number];
const maxPages = 20;
const now = () => new Date().toISOString();

async function visit(browser: Browser, url: URL, viewport: Viewport, scenario: NetworkScenario,
                     directory: string, index: number) {
  const { width, height } = viewport;
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    const issues: Issue[] = [];
    page.on("pageerror", error => issues.push({
      kind: "runtime", severity: "serious", selector: null,
      detail: error.stack ?? error.message,
      action: "Reload with the browser console open and inspect the uncaught exception.",
    }));
    const { status, blocked } = await navigate(page, url, scenario);
    const loaded = status !== null && status < 400 && inScope(page.url(), url);
    const dom = loaded ? await page.evaluate(readDocument) : { links: [], issues: [], anchors: [] };
    if (loaded) issues.push(...dom.issues, ...await accessibility(page));
    const screenshot = `${index}-${viewport.name}.png`;
    await page.screenshot({ path: join(directory, screenshot), fullPage: true, animations: "disabled" });
    const record = {
      url: url.href, resolvedUrl: page.url(), viewport, status, blocked, screenshot, capturedAt: now(),
    };
    return { record, issues, links: dom.links, anchors: new Set(dom.anchors) };
  } finally {
    await context.close();
  }
}

type Visit = Awaited<ReturnType<typeof visit>>;

function brokenLink(target: Visit, href: string, selector: string): Issue | undefined {
  const { status, blocked } = target.record;
  if (blocked) return;
  let detail: string;
  if (status === null) detail = "Navigation failed or timed out.";
  else if (status >= 400) detail = `HTTP ${status}`;
  else {
    const hash = new URL(href).hash.slice(1);
    if (!hash || hash.toLowerCase() === "top" || hash.startsWith(":~:text=")) return;
    let fragment = hash;
    try { fragment = decodeURIComponent(hash); } catch { /* A literal percent is valid in an id. */ }
    if (target.anchors.has(fragment)) return;
    detail = `Missing fragment #${fragment}`;
  }
  return {
    kind: "broken-navigation", severity: "serious", selector, target: href, detail,
    action: `Follow the link to ${href} and check the destination: ${detail}.`,
  };
}

function defaultInspectionScenario(): NetworkScenario { return { name: "baseline" }; }

export async function inspectSite(input: string, outputRoot = "artifacts", scenario: NetworkScenario = defaultInspectionScenario(),
                                  onDirectory?: (directory: string) => void) {
  const start = localTarget(input);
  const startedAt = now();
  await mkdir(outputRoot, { recursive: true });
  const directory = await mkdtemp(join(outputRoot, "run-"));
  onDirectory?.(directory);
  const browser = await chromium.launch();
  const visits: Visit[] = [];
  const urls = new Set([start.href]);
  let truncated = false;
  try {
    // Set iteration includes appended URLs. A link visible at even one width is visited at every width.
    for (const href of urls) {
      const index = visits.length / viewports.length + 1;
      for (const viewport of viewports) {
        const entry = await visit(browser, new URL(href), viewport, scenario, directory, index);
        visits.push(entry);
        for (const link of entry.links) {
          const next = inScope(link.href, start);
          if (!next) continue;
          next.hash = "";
          if (urls.size < maxPages) urls.add(next.href);
          else if (!urls.has(next.href)) truncated = true;
        }
      }
    }
  } finally {
    await browser.close();
  }

  // Attribute failed destinations to their source controls, not to the error page.
  let sequence = 0;
  const findings = visits.flatMap(({ record, issues, links }) => {
    const { url, viewport, screenshot, capturedAt } = record;
    for (const link of links) {
      const destination = inScope(link.href, start);
      if (!destination) continue;
      destination.hash = "";
      const target = visits.find(v => v.record.url === destination.href && v.record.viewport === viewport);
      if (!target) continue;
      const failure = brokenLink(target, link.href, link.selector);
      if (failure) issues.push(failure);
    }
    return issues.map(({ action, ...issue }) => ({
      id: `F${++sequence}`, url, viewport, screenshot, timestamp: capturedAt, ...issue,
      steps: [
        `Set Chromium to ${viewport.width}×${viewport.height} CSS pixels.`, `Open ${url}.`,
        ...(issue.selector ? [`Locate ${issue.selector}.`] : []), action,
      ],
    }));
  });
  const report = {
    startUrl: start.href, startedAt, finishedAt: now(), scenario: scenario.name, truncated,
    pages: visits.map(v => v.record), findings,
  };
  await writeFile(join(directory, "inspection.json"), JSON.stringify(report, null, 2) + "\n");
  return { report, directory };
}

export type Inspection = Awaited<ReturnType<typeof inspectSite>>;
