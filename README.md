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
- `src/network.ts` exposes per-context and per-request scenario hooks. The UI scanner uses the baseline only; no network faults are injected.

## Milestone 3: booking resilience

The separate `src/resilience/` runner requires the same Chromium installation as Milestone 2. No target URL or running server is needed. It creates its own loopback-only Daybreak demo, a fresh SQLite database and an isolated browser context per case. It cannot be pointed at a live booking service.

```powershell
npm.cmd run resilience:local  # Playwright and SQLite only
npm.cmd run resilience        # live Omega tool call, fresh scan and analysis
npm.cmd run typecheck
npm.cmd test                  # both browser suites, no model calls
```

Both inspection commands run the healthy and deliberately defective booking clients through the same seven conditions. The runner clicks **Reserve places** once per case. Retries come from the application, not the test driver.

| Condition | What happens |
| --- | --- |
| `baseline` | Unmodified local POST and confirmation. |
| `interruption` | Reset the first request before it reaches the server, then allow a retry. |
| `lost-response` | Verify the first SQLite commit and HTTP 201, drop the reply, then observe the retry. The healthy client reuses its idempotency key; the defective client changes it. |
| `offline` | Take Chromium offline, submit, reconnect, verify server reachability and check the pending form. |
| `slow` | Hold the successful API response for 800 ms. A delayed success is not a frozen UI. |
| `http-500` | Return HTTP 500 without writing; compare both draft fields. |
| `failed-request` | Abort all attempts before delivery and check that the UI releases the submit button. |

Each `artifacts/resilience-*/` folder contains `bookings.sqlite`, a UI-compatible `inspection.json`, before/after PNGs and Playwright ZIP traces. `pages` holds per-case UI snapshots, observed attempts, injection details and committed rows. `findings` adds expected and actual outcomes, reproduction steps and evidence filenames. The two-second UI deadline starts after transport settles. Match an intent across retries, not a guest name across cases. A finding does not fail the process; incomplete execution or invalid Omega evidence references do.

### Resume resilience analysis without repeating the inspection

```powershell
npm.cmd run resilience:analyze -- artifacts/resilience-RUN
```

Replace `resilience-RUN` with the existing directory name. Passing its `inspection.json` also works. Use only a trusted local demo report. This command does **not** launch Chromium, start the demo, call `inspect_resilience` or change the inspection evidence. It sends the same compact case summary and findings as a fresh run to a tool-free Omega analyst using the existing CLI login. It does not send the database, traces, screenshots or request keys.

`analysis-status.json` distinguishes a completed inspection from pending, failed or completed analysis. Malformed replies or missing/unknown finding references get up to three analysis attempts in total. A transport or authentication failure stops immediately; retry the same command when connectivity or authentication is restored. The status records safe failure categories, missing IDs and whether retries were exhausted, not rejected model text or credentials. A failed command exits nonzero and preserves the report.

Only a validated answer referencing every recorded finding and no unknown IDs is saved to `analysis.json`. A completed run is not reanalyzed. New receipts include the report SHA-256 and analysis trace; `analysis-only` receipts do not claim a new inspection tool call.

To replay a trace, replace `RUN` with the printed directory name:

```powershell
npx.cmd playwright show-trace artifacts/RUN/lost-response-defective.zip
```

For manual practice, `npm.cmd run demo -- 0` prints an available local address. Open `/book` or `/book?mode=defective` there. Use synthetic names only; manual records persist in `artifacts/demo.sqlite`. The automatic runner never uses that database. Neither workflow takes payment or contacts an external booking service. The UI scanner's existing built-in demo stays read-only. Fault testing covers this booking contract in desktop Chromium, not arbitrary forms or third-party sites.
