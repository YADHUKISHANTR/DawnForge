# DawnForge
Autonomous overnight UI testing, resilience analysis and verified code repair

## Milestone 1: live Omega smoke test

Requires Node.js 22.18+ and the Omega CLI (`@future-agi/omega`, tested with 1.5.0) on `PATH` with an OpenAI login. In PowerShell:

```powershell
npm.cmd ci
omega.cmd auth status
npm.cmd run typecheck
npm.cmd run smoke
```

If OpenAI is not connected, use `omega.cmd setup`. No `.env` is required. The optional model override is documented in `.env.example`; keep credentials in Omega, not this repository.

The smoke test uses the CLI's `omega mcp serve` over stdio for a live model request, which can consume quota. Omega's SDK interprets the model's tool selection and runs `node_version` locally. The test exits successfully only if exactly one call succeeds and its result matches `process.version`.

## Milestone 2: UI inspection

After `npm.cmd ci`, install the matching Chromium headless shell once:

```powershell
npx.cmd playwright install chromium --only-shell
npm.cmd test
npm.cmd run inspect
```

`inspect` starts the Daybreak Walking Club demo on a temporary loopback port. The live Omega agent must call `inspect_ui` before it can analyze the returned evidence. Only the demo is available to the model. The browser runs locally; the text summary of findings is sent to the configured model. The command exits nonzero on tool or analysis failure. A completed scan survives an analysis failure.

Each run creates an ignored `artifacts/run-*/` directory:

- `inspection.json` records the scenario, timestamps, each URL/viewport visit and its HTTP status, and findings with severity, reproduction steps and screenshot filenames. Runtime exceptions are page-level (`selector: null`). Repeated defects have a separate ID at each affected width.
- PNGs are Chromium full-page captures, including failed HTTP destinations. A broken-link finding points to the source screenshot and identifies the destination URL.
- `analysis.json` contains the live Omega trace ID, tool call ID and model analysis. Treat the analysis as interpretation, not the source of findings.

To browse the demo yourself, run `npm.cmd run demo` and open the loopback address it prints. To replay an ephemeral run, use that address with the recorded path. Follow **Find a walk → Packing list**. The home and packing pages are controls. The walk page deliberately has a missing image alternative, clipped meeting information, a wide mobile distance strip, a broken map link and a script exception.

To inspect an authorized local app **without sending data to Omega**, use `npm.cmd run scan -- <loopback-url>` (replace the placeholder with the address). Reports can contain sensitive page data. Keep them private.

### Coverage and limits

- Headless Chromium at 1440×900, 768×1024 and 390×844 CSS pixels; these are viewport sizes, not physical devices. The crawler follows rendered same-origin links, not buttons or form submissions. It deduplicates fragments, checks fragment targets and caps discovery at 20 URLs including failed destinations (`truncated` indicates a partial crawl).
- Only HTTP(S) on localhost, 127.0.0.1 or IPv6 loopback is accepted. Requests are limited to same-origin GET/HEAD, service workers and WebSockets are blocked, and top-level redirects are checked hop by hop. Redirected subresources are not followed. Use only trusted, authorized applications, not arbitrary hostile content.
- axe violations, uncaught page exceptions, HTTP/fragment failures and measured geometry are independent checks. Layout checks are heuristics for visible viewport overflow and hard text clipping, not pixel comparisons. Intentional ellipses are skipped. Coverage is the loaded document, not every interaction or later asynchronous state.
- `src/network.ts` exposes per-context and per-request scenario hooks. The current run uses the baseline only; no network faults are injected.
