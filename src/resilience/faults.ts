import { setTimeout as delay } from "node:timers/promises";
import type { Page, Request } from "playwright";
import { startDemo } from "../../demo/site.ts";

export const slowMs = 800;
export const deadlineMs = 2_000;
export const scenarios = {
  baseline: "Submit once without network changes.",
  interruption: "Reset the first POST before delivery; allow the automatic retry.",
  "lost-response": "Commit the first POST, discard its response, then allow the automatic retry.",
  offline: "Go offline before submit. After the failed request, reconnect and check the queued booking.",
  slow: `Hold the real booking response for ${slowMs} ms before delivery.`,
  "http-500": "Return HTTP 500 for the booking POST before any write.",
  "failed-request": "Abort every booking POST before it reaches the server, including retries.",
};
export type Scenario = keyof typeof scenarios;
export type Profile = "healthy" | "defective";

export interface Attempt {
  intent: string;
  requestKey: string;
  startedAt: string;
  finishedAt?: string;
  status?: number;
  failure?: string;
  injection?: string;
  heldMs?: number;
  upstreamStatus?: number;
  committedBeforeDrop?: number;
}

// The interceptor can only be created around a fresh, process-owned demo server.
// Neither the CLI nor the model supplies a destination or an interception pattern.
export async function startTarget(database: string) {
  const demo = await startDemo(0, database);
  const endpoint = `${demo.url}api/bookings`;
  async function attach(page: Page, scenario: Scenario, profile: Profile) {
    const url = `${demo.url}book?mode=${profile}`;
    const assets = new Set([url, ...["style.css", "ridge.svg", "booking.js"].map(path => demo.url + path)]);
    const calls = new Map<Request, Attempt>();
    const context = page.context();
    await context.routeWebSocket("**/*", socket => socket.close());
    page.on("request", req => {
      if (req.url() !== endpoint || req.method() !== "POST") return;
      const { intent, requestKey } = req.postDataJSON();
      calls.set(req, { intent, requestKey, startedAt: new Date().toISOString() });
    });
    page.on("response", response => {
      const call = calls.get(response.request());
      if (call) call.status = response.status();
    });
    page.on("requestfailed", req => {
      const call = calls.get(req);
      if (call) {
        call.finishedAt = new Date().toISOString();
        call.failure = req.failure()?.errorText;
      }
    });
    page.on("requestfinished", req => {
      const call = calls.get(req);
      if (call) call.finishedAt = new Date().toISOString();
    });

    await context.route("**/*", async (route, request) => {
      const call = calls.get(request);
      const asset = request.method() === "GET" && assets.has(request.url());
      if (!call && !asset) return route.abort("blockedbyclient");
      if (call) {
        if (scenario === "offline" && calls.size === 1) {
          // Let Chromium's setOffline take effect. route.fetch uses a separate HTTP client.
          return route.continue();
        }
        if (scenario === "failed-request" || (scenario === "interruption" && calls.size === 1)) {
          call.injection = "reset-before-send";
          return route.abort("connectionreset");
        }
        if (scenario === "http-500") {
          call.injection = "http-500";
          return route.fulfill({ status: 500, json: { error: "Booking service unavailable" } });
        }
      }
      const response = await route.fetch({ maxRedirects: 0, timeout: 5_000 });
      try {
        if (response.status() >= 300 && response.status() < 400) return await route.abort("blockedbyclient");
        if (call) {
          call.upstreamStatus = response.status();
          if (scenario === "lost-response" && calls.size === 1) {
            const row = demo.records().find(r => r.intent === call.intent && r.requestKey === call.requestKey);
            if (!row || response.status() !== 201) throw new Error("No committed operation to interrupt");
            call.committedBeforeDrop = row.id;
            call.injection = "reset-after-commit";
            return await route.abort("connectionreset");
          }
          if (scenario === "slow") {
            call.injection = "hold-response";
            const start = performance.now();
            await delay(slowMs);
            call.heldMs = Math.round(performance.now() - start);
          }
        }
        await route.fulfill({ response });
      } finally {
        await response.dispose();
      }
    });
    return { url, attempts: () => [...calls.values()] };
  }
  return { ...demo, attach };
}
