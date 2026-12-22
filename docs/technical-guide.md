# DawnForge

Autonomous overnight UI testing, network resilience, AI game playtesting, verified code repair and SonarQube Cloud integration.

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

| Condition        | What happens                                                                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseline`       | Unmodified local POST and confirmation.                                                                                                                              |
| `interruption`   | Reset the first request before it reaches the server, then allow a retry.                                                                                            |
| `lost-response`  | Verify the first SQLite commit and HTTP 201, drop the reply, then observe the retry. The healthy client reuses its idempotency key; the defective client changes it. |
| `offline`        | Take Chromium offline, submit, reconnect, verify server reachability and check the pending form.                                                                     |
| `slow`           | Hold the successful API response for 800 ms. A delayed success is not a frozen UI.                                                                                   |
| `http-500`       | Return HTTP 500 without writing; compare both draft fields.                                                                                                          |
| `failed-request` | Abort all attempts before delivery and check that the UI releases the submit button.                                                                                 |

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

## Milestone 4: verified repair candidates

Use the repository root, a clean tracked `demo/` at `HEAD`, the Chromium setup above and signed-in Omega and Tirion CLIs on `PATH`. Other uncommitted project changes are not copied or reset. Use only trusted local Daybreak runs. Reuse the existing **directories** (not `analysis.json`); if needed, `npm.cmd run inspect` and `npm.cmd run resilience:local` produce them. Substitute the printed directory names below.

```powershell
npm.cmd run repair -- overflow artifacts/run-UI
npm.cmd run repair -- duplicate artifacts/resilience-BOOKING
```

Each command costs live model requests. Omega receives the scoped finding, a retry summary if applicable, and the demo client and server sources. DawnForge validates the planner's scope and the Omega SDK dispatches `delegate_tirion` once. Omega's command runner launches headless Tirion with the prompt on stdin, workspace access, `read_slice` and `apply_patch` only, in a new detached Git worktree. Tirion uses its configured model. No fallback edit is substituted on failure. These are local processes, not a security boundary for untrusted repositories. Keep artifacts private.

- `overflow` targets `#distance` on `/walks` in `demo/style.css`. Chromium repeats the full crawl and checks that the strip and its text are visible, fit at 390×844 and do not widen the document.
- `duplicate` targets `demo/booking.js`. The full 14-case matrix uses fresh SQLite storage. A committed POST with a dropped response must retry with the same key, return HTTP 200 and show the one persisted booking in both profiles.

The host runs the original inspectors, serving only the changed asset from the worker. Extra files, staged edits, missing evidence, an unchanged defect or changed unrelated finding identities prevent approval. The original reports, screenshots, traces and database are never the verification destination. A successful run stops at **awaiting approval**. `artifacts/repair-*/` holds `tree/`, `source.json`, `omega-plan.json`, `omega-delegation.json`, `tirion.json`, `candidate.patch`, a fresh inspection folder, `verification.json` and `candidate.json`. A failed attempt retains available evidence and a `failure.json` when the job started. No SonarQube check is run.

If Tirion failed to start with **zero model steps and zero tool calls**, fix its access or login first. `npm.cmd run repair -- retry artifacts/repair-TARGET-ID` reuses the saved Omega plan only at the same Git revision with matching evidence. It requests a new live delegation in a fresh worktree and leaves the failed run intact.

```powershell
$run = 'artifacts/repair-TARGET-ID'
Get-Content "$run/candidate.patch"
Get-Content "$run/verification.json"
Get-FileHash -Algorithm SHA256 "$run/candidate.patch"
npm.cmd run repair -- check $run  # local preflight only; no new browser or model run
git diff -- demo
```

Stop here to leave the project untouched. **Only after reviewing the diff and receipts**, replace `REVIEWED_SHA256` with that patch's 64-character lowercase SHA-256 to approve it explicitly:

```powershell
npm.cmd run repair -- apply $run --approve REVIEWED_SHA256
git diff -- demo
```

Application checks the branch, base commit, target, worktree diff, saved evidence and receipts, then uses `git apply` without staging. It records approval and application separately. Nothing merges, commits or pushes. Keep the worktree until review is complete. The original regression suites deliberately expect the unfixed demo; run `npm.cmd run typecheck` and `npm.cmd test` **before** applying. Repair tests use disposable fixture edits and real Git, Chromium and SQLite, not model calls.

## Milestone 5: unattended overnight runs

Use the Milestone 4 prerequisites, a clean `demo/` and a local filesystem with SQLite locking. Run from the repository root on a machine that will stay awake and has enough space for repeated screenshots, traces and databases. Sign in to both CLIs **before** starting. No approval, merge, commit or push is part of this runner.

```powershell
npm.cmd run overnight:dev
npm.cmd run overnight:dev -- --duration 150s --interval 90s --max-repairs 1 --max-model-requests 22
npm.cmd run overnight:status -- overnight-Ab1234
npm.cmd run overnight:resume -- overnight-Ab1234
```

Replace `overnight-Ab1234` with the printed ID, not a directory. To **start a real six-hour run**, use `npm.cmd run overnight` when ready. This is a foreground command: keep the terminal or scheduled job running. Durations are positive whole numbers followed by `s`, `m` or `h`.

| Option                 | Overnight | Dev  | Limits                                    |
| ---------------------- | --------- | ---- | ----------------------------------------- |
| `--duration`           | `6h`      | `2m` | `1s`–`24h` of operating time              |
| `--interval`           | `30m`     | `1m` | `30s`–`24h` between cycle starts          |
| `--max-repairs`        | `2`       | `1`  | `0`–`2` attempted jobs per run            |
| `--max-model-requests` | `128`     | `28` | `0`–`500` reserved model requests per run |

A cycle starts immediately and finishes even if it crosses the duration limit. Cycles do not overlap or accumulate a catch-up backlog. Each cycle makes fresh UI/axe captures and runs the complete booking fault matrix. Omega dispatches the inspections; the host ranks real evidence and groups recurring defects across widths, ports and cycles. A confirmed duplicate booking takes priority over mobile overflow. The existing Omega/Tirion engine creates a detached checkout and independently verifies each repair. Repeated sightings of an attempted target on the same revision do not trigger another delegation. Only a confirmed transient provider failure before any plan was saved can use a remaining repair slot in a later cycle.

Limits are conservative **reservations**, not measured billing: each Omega scan reserves three requests, and a repair reserves sixteen (three planning, three delegation, ten Tirion). They are checkpointed before dispatch and not refunded on interruption. Insufficient budget skips the model, not local inspections. `--max-model-requests 0 --max-repairs 0` runs local scans only. Provider failure before inspection dispatch falls back to the real local inspector and pauses new model requests for five operating minutes (30 for quota/rate limits or authentication failures). No account switching or limit bypass. Scan/repair worker deadlines are 6/15 minutes, Git calls 30 seconds, and the headless Tirion task has its own 240-second limit and fails rather than asking for permission. Model inputs and permissions are as described above. On Windows the runner uses the default npm and Tirion install directories, Node's directory, System32 and Git for Windows, not the project's executable search path.

### Checkpoints, recovery and morning review

`artifacts/overnight-*/` contains an atomically replaced `checkpoint.json`, `events.jsonl`, `summary.json`, a SQLite ownership lock and unique attempt records. The checkpoint is authoritative: the other views are regenerated on stage transitions and resume. Evidence remains in the original sibling `run-*`, `resilience-*` and `repair-*` directories. Keep all of these together. The summary includes severity-ranked findings, recurrence counts, screenshot/trace references, completed inspections, elapsed and offline time, failures, recoveries, Omega IDs and pending patches. No dashboard is required.

Ctrl+C requests a pause at a stage boundary. After a hard interruption `status` reports `interrupted` when the OS lock is free. Resume uses the original options, request reservations, branch and commit. Active time is measured with a monotonic clock and checkpointed about every two seconds; downtime and long suspension gaps do not advance the schedule. The last uncheckpointed interval can be lost. Resume adopts completed evidence or an intact verified candidate, retries an incomplete inspection at most once, and never automatically replays an uncertain repair. Inspect partial worktrees manually. Pending candidates are rechecked on resume and at completion. `completed-with-errors` exits nonzero; inspect the recorded failure categories even if local scans succeeded.

```powershell
$run = 'artifacts/overnight-Ab1234'
Get-Content "$run/summary.json" -Raw | ConvertFrom-Json | Select-Object status,elapsedMs,completedCycles,uniqueFindings,recurringFindings,pendingApprovals
Get-Content "$run/events.jsonl"
npm.cmd run repair -- check artifacts/repair-TARGET-ID
```

Status and the report are snapshots, not approval. Use the Milestone 4 review process or the local dashboard below. Stale or changed candidates must not be applied.

## Milestone 6: local dashboard

From the Git repository root, use Node.js 22.18+ and Git. Install dependencies and Chromium once (skip the first two commands if already set up):

```powershell
npm.cmd ci
npx.cmd playwright install chromium --only-shell
npm.cmd run dashboard
```

Open the **full private link printed in that terminal**, including the `#…` fragment. The server listens only on `http://127.0.0.1:4317/`; the bare address does not authorize a new tab. The browser stores the key in tab session storage and removes it from the address bar. Each server restart issues a different key. If access fails, reopen the latest terminal link. Do not share it, proxy it or bind it to a network interface. No `.env`, model login or running demo is needed to review existing results.

- **Overview / Run History:** select a saved `overnight-*` run, including local and development runs. The authoritative `checkpoint.json` supplies the counts, operating time, downtime and timeline. A finding repeated at several widths counts once; recurrence requires more than one cycle. The approval count covers **all** local jobs. Unreadable checkpoints are not usable runs.
- **New run:** choose **Local scans · no models** for real Chromium and SQLite inspections with zero repair and model budgets. For one short cycle, set duration `1s` and interval `30s`, then check the confirmation and start. A cycle finishes in full even if it exceeds the duration. Development and overnight presets are **live**, use the Milestone 5 defaults and require the signed-in CLIs. Review the model-use warning and settings before starting. A clean tracked `demo/` is required.
- **Resume run:** keep the server terminal open. Closing the browser does not stop the worker. Ctrl+C requests a pause at a stage boundary. Restart the dashboard, select the interrupted run and confirm resume on the original branch and commit. Resume keeps the saved limits, including any live model budget. The dashboard serializes its own runs and decisions; do not launch a separate CLI worker or change checkouts concurrently. Updates are polled; use Refresh for a fresh snapshot.
- **Findings:** filter by severity, category or text, then open a finding and select a cycle/viewport to see its steps, image and local evidence references. Keep sibling inspection and repair directories intact. Missing or changed inspection evidence can make a capture unavailable. ZIP traces are file references, not embedded players (use the Milestone 3 trace command).
- **Repairs:** this is the workspace-wide list, not just the selected run. Compare the original inspection with independent candidate verification above the diff. Booking counts are per submission intent, not database totals; the dropped-response test shows the HTTP retry result and whether the key was reused. Overflow shows recorded CSS-pixel viewport and element bounds when present. Missing or changed evidence is not replaced with estimates. Inspect the diff, SHA-256, screenshots and execution receipts. A historical pass is neither an application nor permission to apply: jobs from another revision or with changed evidence are stale. Only a current pending job offers a decision. Review and explicitly confirm the exact patch; review tokens expire after 15 minutes or a new review of the job. **Apply writes an unstaged edit to the original checkout**; rejection records a permanent decision. Neither action commits, merges or pushes. The historical overnight summary is not rewritten. Keep the detached worktree until review is complete.
- **Morning Report → Download HTML:** export the summary, priority findings, suggested follow-ups, repair outcomes and expandable evidence references. The print-friendly, self-contained report embeds up to two selected PNGs from the checked inspection, up to 4 MiB each. If a capture is unavailable or too large, the reference stays in the evidence index. Older runs bind screenshot filenames, not individual PNG hashes, to their inspection report. The export contains no scripts, access key, databases or trace archives. It can include sensitive screenshots, IDs, and filenames; keep it private.

This is a single-user dashboard for trusted local Daybreak artifacts, not a hosted service, authentication system or arbitrary-site scanner. Standalone scans are not overnight history. No data is seeded. An empty workspace needs a run before it has metrics. A new checkout cannot reproduce saved results without the ignored `artifacts/` directories.

```powershell
npm.cmd run typecheck
npm.cmd test
node tests/dashboard-capture.ts overnight-6lalpf
node tests/dashboard-capture.ts overnight-Dn4Gk3
```

The last two commands are optional: substitute **completed** local IDs that actually exist. Each cross-checks saved summaries, events and inspection evidence and writes five full-page PNGs at each of 1440×960, 768×1024 and 390×844 into a fresh `artifacts/dashboard-*/` folder. They check axe and horizontal overflow, not physical devices or every interaction. Dashboard tests run in temporary clones with fresh local artifacts and no model calls. Clearly marked test-only receipt fixtures exercise the approval gate; Playwright, SQLite, Git, inspection reports and candidate verification run for real. No saved production repair or worktree is required.

## Milestone 7: autonomous AI game playtesting

DawnForge includes Beacon Run, a controlled browser-based game designed to demonstrate autonomous gameplay testing and independently reproducible gameplay defects.

The objective is to collect three energy cells and reach the exit to activate the relay.

```powershell
npm.cmd run game -- serve
npm.cmd run game -- local
npm.cmd run game -- live --actions 16 --requests 16 --timeout-ms 240000
```

- `serve` starts the playable game for manual interaction.
- `local` performs deterministic gameplay checks without model requests.
- `live` runs a bounded autonomous Omega gameplay episode.

Omega receives the player-visible board, score, collected-cell count, game phase and status as text. The model independently selects one of six allowed actions: up, down, left, right, pause or restart.

The host executes the selected action in Chromium and records the resulting visible state, timestamp and Omega tool receipt. The model does not receive hidden game state or source code.

The game verifier checks scoring, restart behavior, paused movement, board integrity, responsive layout and browser errors. Suspected defects are independently reproduced in fresh browser sessions.

Each `artifacts/game-*/` directory contains an inspection record and available screenshot evidence. The inspection distinguishes autonomous findings from deterministic local probes.

### Latest autonomous episode

During the first cycle of `overnight-rmS3PR`, episode `game-RvrpZt` recorded:

- 16 independently selected Omega actions.
- Three unique energy cells collected.
- Expected score: 300.
- Final observed score: 600.
- Independently verified scoring defect.
- Final outcome: budget reached; game objective not completed.

The scoring invariant detected the first discrepancy on action 11. Replaying that input prefix in a fresh browser reproduced 400 points instead of 300.

A separate local probe confirmed that restarting retained previously collected cells.

See the [recorded gameplay inspection](evidence/overnight-rmS3PR/game-RvrpZt/inspection.json) and [scoring reproduction screenshot](evidence/overnight-rmS3PR/game-RvrpZt/G1.png).

Coverage is intentionally limited to the bundled Beacon Run game. The implementation is not a general-purpose agent for testing arbitrary online games.

## Milestone 8: SonarQube Cloud integration

DawnForge integrates live SonarQube findings with Omega-driven repair decisions, Tirion implementation, independent candidate verification and protected GitHub pull requests.

The complete workflow, setup requirements and limitations are documented in the [SonarQube integration guide](sonarqube.md).

### Read-only inspection

```powershell
npm.cmd run sonar -- inspect
```

This retrieves the configured SonarQube Cloud project's open issues and main analysis status. The inspection records its timestamp, analysis identifier, analyzed revision and quality gate.

No model request is required for inspection. Local evidence is stored in the Git-ignored `.dawnforge-sonar/` directory.

### Scoped repair delegation

```powershell
npm.cmd run sonar -- propose --issue ISSUE_KEY
```

Replace `ISSUE_KEY` with a supported open issue from the inspected revision.

The proposal workflow:

1. Validates the issue, target file, analyzed revision and supported repair scope.
2. Allows Omega to select the authorized repair or defer.
3. Delegates the selected repair to Tirion in a detached Git worktree.
4. Independently checks the exact patch, execution receipts, typechecking and regression tests.
5. Records the locally verified candidate as awaiting quality-gate verification and developer approval.

Unsupported findings remain inspection-only. The model cannot authorize arbitrary files, commands or issue suppression.

The proposal is bounded to one Omega request and at most ten Tirion requests. Live model usage requires configured CLI authentication.

### Pull request quality gate verification

After reviewing a locally verified candidate, a developer can publish the exact patch through a separate branch and pull request.

```powershell
npm.cmd run sonar -- gate-pr CANDIDATE_ID PR_NUMBER COMMIT_SHA
```

Replace the three placeholders with the actual candidate identifier, pull request number and candidate commit SHA.

The verifier binds the result to the candidate patch, recorded base revision, pull request head commit, execution receipts and official SonarCloud check. It also checks the required status-check protection on the target branch.

Missing, stale, failed or mismatched checks do not qualify as a passing candidate result.

The standalone branch-analysis verification remains a separate workflow. A passing PR check is not substituted for a missing standalone branch analysis.

A passing quality gate does not automatically approve or merge the candidate. The developer retains control of the final merge.

### Demonstrated SonarQube repair

SonarQube reported `typescript:S7737` in `src/engine.ts`, concerning the default `scenario` parameter.

Omega selected the issue and delegated it to Tirion, which produced a narrow factory-function rewrite. Independent local verification passed, and the official SonarCloud PR check passed on exact candidate commit `51f6dd5`.

The repository's main branch was protected by the required SonarCloud Code Analysis check. The reviewed repair was merged through [PR #8](https://github.com/YADHUKISHANTR/DawnForge/pull/8).

The exact PR verification implementation was subsequently merged through [PR #9](https://github.com/YADHUKISHANTR/DawnForge/pull/9).

Reviewed evidence:

- [Fetched issue](evidence/sonar-m8/inspection.json)
- [Omega decision](evidence/sonar-m8/decision.json)
- [Tirion execution receipt](evidence/sonar-m8/tirion.json)
- [Exact candidate patch](evidence/sonar-m8/candidate.patch)
- [Independent verification](evidence/sonar-m8/verification.json)
- [PR quality gate receipt](evidence/sonar-m8/pr-gate.json)

These are historical records of the completed repair demonstration, not instructions to reapply the patch or reuse an old quality gate.

### Overnight integration

The overnight runner supports the additional options:

| Option              | Purpose                                                       |
| ------------------- | ------------------------------------------------------------- |
| `--engines all`     | Enable UI, resilience and game inspections.                   |
| `--game-actions 16` | Limit the autonomous gameplay episode to 16 selected actions. |
| `--game-timeout 4m` | Set the gameplay deadline.                                    |
| `--sonar inspect`   | Enable the read-only SonarQube observation.                   |

The SonarQube stage runs during the first cycle. It consumes no model requests or repair slots.

SonarQube repair delegation is a separate bounded CLI workflow; it does not automatically run during overnight inspection.

The game engine attempts one autonomous episode per overnight run when its model budget permits. Subsequent gameplay inspections use deterministic local checks.

Existing checkpoint, repair approval, isolation and budget safeguards remain in place.

## Latest six-hour execution

The recorded Milestone 8 run used:

```powershell
npm.cmd run overnight -- --duration 365m --interval 45m --engines all --game-actions 16 --game-timeout 4m --max-model-requests 80 --max-repairs 2 --sonar inspect
```

Run ID: `overnight-rmS3PR`

Tested revision: `f54d15835ccaab06b5b8ec770f2b774912aa8205`

| Metric                        |            Result |
| ----------------------------- | ----------------: |
| Operating time                | 6 hours 5 minutes |
| Completed cycles              |                 9 |
| UI inspections                |                 9 |
| Resilience inspections        |                 9 |
| Gameplay inspections          |                 9 |
| Total browser inspections     |                27 |
| Unique findings               |                11 |
| Verified repair candidates    |                 2 |
| Execution failures            |                 0 |
| Recovery events               |                 0 |
| Separate SonarQube inspection |         Completed |

The run generated verified candidates for duplicate booking and mobile horizontal overflow. Both remained pending developer approval.

The host continued deterministic testing after reaching the internal model-request limit in cycle 6.

SonarQube's saved inspection reported a passing main quality gate, zero open issues and an analyzed revision matching the overnight checkout.

The SonarQube static-analysis result is separate from the runtime and gameplay defects found by DawnForge.

### Review the latest saved run

```powershell
npm.cmd run overnight:status -- overnight-rmS3PR
npm.cmd run dashboard
```

These commands review existing local evidence when the corresponding artifact directories are available.

Public submission evidence:

- [Latest timestamped run log](../runs/overnight-rmS3PR.jsonl)
- [Latest run summary](evidence/overnight-rmS3PR/summary.json)
- [SonarQube overnight inspection](evidence/overnight-rmS3PR/sonar-inspection.json)
- [Latest Morning Report](evidence/DawnForge-Morning-Report-M8.html)

The original six-hour run and separate interruption-recovery demonstration remain available as historical evidence. Their underlying records are not overwritten by the Milestone 8 run.

Complete local artifacts and detached repair worktrees remain private and Git-ignored. Only reviewed submission evidence is published.
