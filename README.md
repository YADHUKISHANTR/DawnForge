# DawnForge

**Better software. Better games. By dawn.**

DawnForge is an autonomous overnight software testing agent
and AI game playtester powered by Omega and Tirion.

While developers sleep, DawnForge inspects web applications,
simulates network failures, autonomously plays browser games,
detects defects, and generates independently verified repair
candidates for human approval.

By morning, developers receive an evidence-driven report with
prioritized findings, screenshots, execution traces, and
verified repair proposals — without automatic merges.

- **UI Inspection:** Playwright and axe detect accessibility
  violations, broken links, runtime errors, and responsive
  layout defects across multiple viewport sizes.

- **Network Resilience Testing:** Simulates seven network
  conditions and independently verifies database integrity
  using SQLite.

- **Autonomous AI Game Playtester:** Omega observes the
  visible game state and independently chooses its next move
  in Beacon Run. Gameplay defects are reproduced through
  independent browser replays.

- **Verified Code Repair:** Tirion generates targeted patches
  in isolated Git worktrees. DawnForge independently verifies
  candidates before requesting developer approval.

- **Overnight Execution:** Unattended scheduled testing with
  persistent checkpoints, crash recovery, finding deduplication,
  and controlled AI request budgets.

- **Morning Report:** An accessible dashboard presents findings,
  screenshots, verified repair candidates, execution history,
  and downloadable HTML reports.

## Demo video

[Watch DawnForge in action](https://youtu.be/8tZh5EweYEg)

## Code quality

[View DawnForge on SonarQube Cloud](https://sonarcloud.io/dashboard?id=YADHUKISHANTR_DawnForge)

SonarQube Cloud is used for static code analysis,
reliability and security checks throughout development. Milestone 8 adds an
opt-in [SonarQube inspection and candidate verification workflow](docs/sonarqube.md).
It was not part of the published six-hour run.

## AI tools used

- **Tirion:** Primary development and automated repair worker.
- **Omega:** Agent orchestration, autonomous testing and gameplay.
- **ChatGPT:** Project planning, development guidance and documentation.
- **Google Gemini:** Three-second logo animation for the demo video.

## Architecture

| Component           | Role                                                                                                                                                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Omega**           | The model-facing orchestrator. DawnForge uses the Omega CLI and SDK to select allowlisted inspection or game tools, interpret observations, scope repair plans, and dispatch a Tirion repair task.                                                                   |
| **Tirion**          | The coding worker. It uses its own configured model to edit one allowlisted file in a detached Git worktree. It does not verify, approve, or apply the patch to the original checkout.                                                                               |
| **Playwright**      | The browser executor and verifier. It drives headless Chromium, injects controlled booking failures, records screenshots and traces, and repeats checks independently of the model and coding worker.                                                                |
| **SQLite**          | The booking source of truth: persisted rows distinguish a lost reply from a lost write or duplicate booking. A separate SQLite lock coordinates ownership of an overnight run; the JSON checkpoint records progress.                                                 |
| **SonarQube Cloud** | Opt-in read-only Cloud API integration. Omega can select a supported finding for a detached Tirion repair. Independent local checks and a gate for the exact analyzed candidate commit remain separate from developer approval. |

## Submission evidence

| Execution evidence            | Timestamped log                                          | Run summary                                            |
| ----------------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| Six-hour unattended execution | [Event log](runs/overnight-d9s6oE.jsonl)                 | [Summary](docs/evidence/overnight-d9s6oE/summary.json) |
| Interruption and recovery     | [Event log](docs/evidence/overnight-gqThqy/events.jsonl) | [Summary](docs/evidence/overnight-gqThqy/summary.json) |

### Six-hour overnight run

`overnight-d9s6oE` ran at revision `9436589` and recorded **6 hours 5 minutes** of operating time. It finished as `completed-with-errors`: a model response in cycle 3 was rejected, but the resilience inspection still completed.

| Metric                                                     |              Recorded result |
| ---------------------------------------------------------- | ---------------------------: |
| Completed cycles                                           |                            9 |
| Completed inspections                                      | 27 (9 UI, 9 booking, 9 game) |
| Unique findings after deduplication                        |                           11 |
| Independently verified repair candidates awaiting approval |                            2 |
| Model-response failures                                    |                            1 |
| Recovery events                                            |                            0 |

The two candidates address duplicate bookings after a lost response (`repair-duplicate-WeD6ap`) and mobile overflow on the walk page (`repair-overflow-mdJDEP`). Both have passing verification receipts. Neither was approved or applied. The saved run is indexed by `artifacts/overnight-d9s6oE/summary.json`, with the underlying `checkpoint.json` and `events.jsonl` in the same directory.

### Autonomous gameplay and independent replay

In cycle 1, `game-PsR9uz` recorded **16 model-selected actions**, each with an Omega tool receipt. The agent collected **all 3 energy cells**. Revisiting an already collected cell awarded extra points: the score at the end of the episode was **500 instead of 300**. The agent hit its action and request budget while the game was still in `Playing`; it did **not** reach the exit or finish the game.

The host's scoring invariant first flagged the defect on action 12. An independent deterministic replay of that 12-input prefix reproduced **400 instead of 300**. That earlier score is the reproduction checkpoint, not the final score of the 16-action episode. A separate restart defect came from a scripted local probe, not the autonomous episode. See `artifacts/game-PsR9uz/inspection.json`, `beacon.png` for the final state, and `G1.png` for the scoring reproduction. The scoring finding is not one of the overnight run's two verified repair candidates.

### Separate interruption-recovery demonstration

The recovery demonstration, `overnight-gqThqy`, was deliberately
interrupted during a resilience inspection.

After restarting, DawnForge restored its saved checkpoint,
preserved the completed UI inspection, retried the incomplete
inspection, and completed the remaining stages without
repeating completed work.

| Metric                | Recorded result |
| --------------------- | --------------: |
| Recovery events       |               1 |
| Completed cycles      |               1 |
| Completed inspections |               3 |
| Unique findings       |              11 |
| Failures              |               0 |
| Operating time        |  64.302 seconds |
| Downtime              | 106.247 seconds |

This demonstrates checkpoint-based crash recovery separately
from the six-hour overnight run, `overnight-d9s6oE`.

**Evidence availability:** The reviewed timestamped execution
logs and run summaries are included in the repository under
[docs/evidence](docs/evidence/).

The original `artifacts/` directory remains Git-ignored.
Historical screenshots, browser traces and detached repair
worktrees are retained locally. A fresh clone can reproduce
the local demonstrations but will not contain the historical
dashboard results.

## Quick start

Run from the repository root. You need **Node.js 22.18 or later**, npm, Git, and Playwright's Chromium headless shell. The examples use Windows PowerShell (`npm` and `npx` replace `npm.cmd` and `npx.cmd` in a POSIX shell).

```powershell
npm.cmd ci
npx.cmd playwright install chromium --only-shell
npm.cmd run resilience:local
npm.cmd run game -- local
npm.cmd run dashboard
```

These commands do not call a model. Open the **full private dashboard link** printed in the terminal; do not share it. The dashboard can review saved overnight and game evidence, and its **Local scans · no models** preset can populate a new run. To play Beacon Run manually, use `npm.cmd run game -- serve` or open the playable board from the Game Playtester tab. For a model-free crawl of an authorized loopback app, use `npm.cmd run scan -- <loopback-url>`.

### Authentication for optional live features

Install the Omega CLI (`@future-agi/omega`, tested with `1.5.0`) on `PATH`. Run `omega.cmd auth status` and use `omega.cmd setup` if OpenAI is not connected. No `.env` is required; keep credentials in the CLIs, not in the repository. For live repairs, install Tirion and sign in with its configured provider before launching DawnForge. The Windows overnight runner expects standard CLI install locations; see the [technical guide](docs/technical-guide.md).

- `npm.cmd run smoke` checks the live Omega connection; `npm.cmd run inspect` runs the built-in UI inspection with Omega analysis.
- `npm.cmd run game -- live --actions 16 --requests 16 --timeout-ms 240000` starts a new autonomous episode. This sets the saved episode's limits, not its moves or outcome.
- `npm.cmd run overnight:status -- overnight-d9s6oE` reads the saved completed run when its artifacts are present. Live run and resume commands are in the technical guide. Live commands can send data to configured providers and consume quota.

## Game Playtester: what it can and cannot do

The player sees a text representation of the rendered board, cell count, score, and game phase—not screenshots, hidden game state, or source code. It can choose only one of six actions per observation: up, down, left, right, pause, or restart. The model does not generate arbitrary inputs or choose a target URL. The host enforces action, request, and time limits; it does not substitute a scripted move when a model response fails.

Deterministic local probes and independent replay are separate from model play. They check the scoring and reset rules, paused movement, board state, layout, and browser errors. `game -- local` records no model-selected actions. Coverage is limited to the built-in Beacon Run demo in Chromium; the application is not a general game-playing agent, and an episode can end without completing the objective.

## Verified repair and human approval

1. **Bind the plan to evidence.** DawnForge validates the finding and allowed target before Omega delegates to Tirion. The supported targets are the Daybreak distance strip, the booking retry bug, and Beacon Run scoring.
2. **Isolate and verify the edit.** Tirion edits a single file in a detached worktree. DawnForge's own verifier replays the relevant browser checks with fresh evidence and checks unrelated controls. For example, booking verification requires the retry to reuse its key and leave exactly one committed booking per intent; overflow verification measures visible content at the mobile viewport.
3. **Require an explicit decision.** A passing receipt puts the candidate in **awaiting approval**, not in the original checkout. Review the diff, evidence, and patch SHA-256. The dashboard requires confirmation with a current, patch-bound review token; the CLI requires `--approve` with the exact reviewed digest. A read-only preflight such as `npm.cmd run repair -- check artifacts/repair-duplicate-WeD6ap` does not apply or re-run the repair.

Before applying, the gate rechecks the branch and base revision, source evidence, verification and delegation receipts, the exact worktree diff, and the unchanged target file. It refuses stale or changed candidates. An explicit apply writes only an **unstaged** edit and records approval and application separately. DawnForge does not commit, merge, or push it. Keep the demonstration checkout and both detached worktrees intact until filming is complete.

## Tests, limitations, and security boundaries

```powershell
npm.cmd run typecheck
npm.cmd test
```

The test suite needs Git and the Chromium installation above. It exercises browser inspection, booking resilience, model-reply validation, repair gates, checkpoint recovery, the dashboard, and game replay without live model calls. The bundled defects are intentional; test fixtures keep their edits separate from the demonstration checkout.

- **Coverage:** The link crawler supports only loopback HTTP(S), follows rendered same-origin links with GET/HEAD, and caps URL discovery. It does not submit arbitrary forms or exhaustively test interactive states. Chromium viewport sizes are not physical devices. Booking fault injection runs only against the bundled demo with synthetic data.
- **Recovery:** Checkpoints preserve completed evidence and saved budgets. On the original branch and revision, resume can adopt finished work or retry an incomplete inspection within its limits; it does not automatically replay an uncertain repair or resume mid-game from a saved move. A development run, live or local-only, is not evidence of a six-hour run.
- **Trust and privacy:** Use trusted, authorized local apps and artifacts. The dashboard is loopback-only and single-user; its private session link is not a hosted authentication system. The detached worktree and Tirion tool allowlist limit the intended edit, not the risk of running untrusted repositories. Live modes send scoped observations or source to configured model providers. Keep login state, links, screenshots, traces, databases, worktrees, and reports private unless reviewed for release.

The [technical guide](docs/technical-guide.md) preserves the original milestone documentation, including the booking scenario matrix, repair CLI, overnight configuration and recovery procedures, and dashboard evidence details.
