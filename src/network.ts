import type { BrowserContext, Page, Request } from "playwright";

export interface NetworkScenario {
  name: string;
  // Future scenarios can configure latency or offline behaviour per isolated context.
  configure?: (context: BrowserContext) => Promise<void>;
  beforeRequest?: (request: Request) => Promise<void>;
}

export function localTarget(input: string) {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Only credential-free HTTP(S) loopback URLs are authorized.");
  }
  url.hash = "";
  return url;
}

export function inScope(input: string, base: URL) {
  const url = URL.parse(input, base);
  if (!url || url.origin !== base.origin || url.protocol !== base.protocol || url.username || url.password) return;
  return url;
}

// Playwright only routes the first URL of a redirect chain. Fetch one hop at a time
// and restart top-level navigation at each allowed Location, preserving relative URLs.
export async function navigate(page: Page, start: URL, scenario: NetworkScenario) {
  const context = page.context();
  await scenario.configure?.(context);
  await context.routeWebSocket("**/*", socket => socket.close());
  let redirect: URL | undefined;
  let blocked = false;
  await context.route("**/*", async (route, request) => {
    const url = inScope(request.url(), start);
    if (!url || !["GET", "HEAD"].includes(request.method())) return route.abort("blockedbyclient");
    await scenario.beforeRequest?.(request);
    const response = await route.fetch({ maxRedirects: 0, timeout: 10_000 }).catch(() => undefined);
    if (!response) return route.abort("failed");
    try {
      const location = response.headers().location;
      if (location && [301, 302, 303, 307, 308].includes(response.status())) {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          redirect = inScope(location, url);
          blocked = !redirect;
        }
        return await route.abort("blockedbyclient");
      }
      await route.fulfill({ response });
    } finally {
      await response.dispose();
    }
  });

  let target = start;
  for (let hop = 0; hop <= 5; hop++) {
    redirect = undefined;
    const response = await page.goto(target.href, { waitUntil: "load", timeout: 15_000 }).catch(() => null);
    if (!redirect) return { status: response?.status() ?? null, blocked };
    target = redirect;
  }
  return { status: null, blocked: false };
}
