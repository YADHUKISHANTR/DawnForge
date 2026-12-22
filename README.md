# DawnForge

**Better software. Better games. By dawn.**

DawnForge is an autonomous overnight software testing agent and AI game playtester powered by **Omega, Tirion and SonarQube Cloud**.

While developers sleep, DawnForge inspects web applications, simulates network failures, autonomously plays browser games, detects defects and produces independently verified repair candidates for human approval.

DawnForge also reads real SonarQube Cloud findings, delegates supported code repairs through Omega to Tirion, and verifies quality gates against exact pull request commits.

By morning, developers receive an evidence-driven report with prioritized findings, screenshots, execution traces and verified repair proposals — without automatic merges.

## Features

- **UI Inspection:** Playwright and axe detect accessibility violations, broken links, runtime errors and responsive layout defects across multiple viewport sizes.
- **Network Resilience Testing:** Simulates seven network conditions and independently verifies database integrity using SQLite.
- **Autonomous AI Game Playtester:** Omega observes the visible game state and independently chooses its next move in Beacon Run. Gameplay defects are reproduced through independent browser replays.
- **Verified Code Repair:** Omega plans supported repairs and delegates implementation to Tirion in isolated Git worktrees. DawnForge independently verifies candidates before requesting developer approval.
- **SonarQube Integration:** Reads live code-quality findings, supports scoped Omega-to-Tirion repair delegation and verifies passing quality gates on exact pull request commits.
- **Overnight Execution:** Unattended scheduled testing with persistent checkpoints, crash recovery, finding deduplication and controlled AI request budgets.
- **Morning Report:** A local dashboard presents prioritized findings, screenshots, repair candidates, execution history, SonarQube evidence and downloadable HTML reports.

## Demo video

[Watch the original DawnForge demonstration](https://youtu.be/8tZh5EweYEg)

The original demonstration predates the completed Milestone 8 integration.

## Latest results

The upgraded DawnForge completed a genuine six-hour unattended run on December 22, 2026, at revision `f54d158`.

| Metric                                   |   Recorded result |
| ---------------------------------------- | ----------------: |
| Operating time                           | 6 hours 5 minutes |
| Completed cycles                         |                 9 |
| Completed inspections                    |                27 |
| Unique findings                          |                11 |
| Critical findings                        |                 2 |
| Serious findings                         |                 6 |
| Moderate findings                        |                 3 |
| Independently verified repair candidates |                 2 |
| Execution failures                       |                 0 |
| Recovery events                          |                 0 |
| SonarQube overnight inspection           |         Completed |
| SonarQube main quality gate              |            Passed |
| Open SonarQube issues at inspection time |                 0 |

The 27 inspections comprise nine UI, nine resilience and nine gameplay inspections. A separate read-only SonarQube inspection was completed during the first cycle.

## Submission evidence

| Evidence                                       | Timestamped log                                          | Run summary                                            |
| ---------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| Latest six-hour run with SonarQube integration | [Event log](runs/overnight-rmS3PR.jsonl)                 | [Summary](docs/evidence/overnight-rmS3PR/summary.json) |
| Interruption and recovery demonstration        | [Event log](docs/evidence/overnight-gqThqy/events.jsonl) | [Summary](docs/evidence/overnight-gqThqy/summary.json) |
| Original six-hour run (historical)             | [Event log](runs/overnight-d9s6oE.jsonl)                 | [Summary](docs/evidence/overnight-d9s6oE/summary.json) |

### Morning reports

- **[Latest Morning Report — Milestone 8](docs/evidence/DawnForge-Morning-Report-M8.html)**
- [Original Morning Report](docs/evidence/DawnForge-Morning-Report.html)

Download the HTML files and open them in a browser for the formatted reports.

## SonarQube Cloud integration

[View DawnForge on SonarQube Cloud](https://sonarcloud.io/project/overview?id=YADHUKISHANTR_DawnForge)

Milestone 8 connects live SonarQube findings to a bounded and independently verified repair workflow.

1. DawnForge retrieves open issues through the SonarQube Cloud API.
2. Omega reviews supported findings and chooses whether to delegate a repair.
3. Tirion implements the selected repair in an isolated Git worktree.
4. DawnForge independently verifies the exact candidate patch and execution receipts.
5. A developer reviews the candidate and publishes it through a pull request.
6. DawnForge verifies the official SonarCloud check against the exact candidate commit.
7. GitHub branch protection requires the SonarCloud check to pass before merging.

The final merge remains under developer control.

### Demonstrated live repair

SonarQube reported `typescript:S7737` in `src/engine.ts`, concerning an object literal used as the default value for the `scenario` parameter.

Omega selected the issue and delegated it to Tirion. Tirion generated a targeted patch that replaced the default object literal with a factory function.

The patch passed independent local verification and the official SonarCloud quality gate on the exact candidate commit `51f6dd5`.

- [SonarQube inspection](docs/evidence/sonar-m8/inspection.json)
- [Omega decision](docs/evidence/sonar-m8/decision.json)
- [Tirion execution receipt](docs/evidence/sonar-m8/tirion.json)
- [Candidate patch](docs/evidence/sonar-m8/candidate.patch)
- [Independent verification](docs/evidence/sonar-m8/verification.json)
- [Exact PR quality gate verification](docs/evidence/sonar-m8/pr-gate.json)
- [Verified and merged repair — PR #8](https://github.com/YADHUKISHANTR/DawnForge/pull/8)
- [PR verification implementation — PR #9](https://github.com/YADHUKISHANTR/DawnForge/pull/9)

The repaired issue was no longer open in the subsequent main-branch inspection. The protected main branch requires the official SonarCloud Code Analysis check.

This live repair demonstration occurred separately, before the latest overnight run. The overnight SonarQube stage is read-only: it records the project's quality gate and open issues without consuming model requests or repair slots.

See the [SonarQube integration guide](docs/sonarqube.md) for supported repair scope, verification requirements and CLI commands.

## Latest six-hour overnight run

Run `overnight-rmS3PR` completed successfully with no execution failures.

Two independently verified repair candidates were generated:

- Duplicate booking after a lost network response (`repair-duplicate-IAyq9M`).
- Mobile horizontal overflow (`repair-overflow-Ds54OV`).

Neither candidate was automatically approved or applied.

DawnForge used Omega for live inspection and gameplay decisions and continued deterministic inspections after reaching its internal model budget. This allows scheduled testing to continue without uncontrolled model spending.

The [saved SonarQube inspection](docs/evidence/overnight-rmS3PR/sonar-inspection.json) confirms that the analyzed revision matched the overnight revision, its main quality gate passed and no open issues were returned.

The SonarQube result concerns static code analysis; the 11 runtime and gameplay findings are separate.

## Autonomous gameplay and independent replay

During the first cycle of the latest run, `game-RvrpZt` recorded 16 model-selected actions with individual Omega tool receipts.

The agent collected all three energy cells and exposed a scoring defect: revisiting an already collected energy cell awarded extra points.

| Gameplay metric               | Result                   |
| ----------------------------- | ------------------------ |
| Model-selected actions        | 16                       |
| Unique energy cells collected | 3/3                      |
| Expected score                | 300                      |
| Final observed score          | 600                      |
| Scoring defect                | Independently reproduced |
| Episode outcome               | Budget reached           |

The scoring invariant first detected the defect on action 11. An independent deterministic replay reproduced a score of 400 instead of 300 at that checkpoint.

The autonomous episode did not reach the exit before its action budget expired. A separate restart defect was detected through a scripted local probe.

- [Complete gameplay inspection and action receipts](docs/evidence/overnight-rmS3PR/game-RvrpZt/inspection.json)
- [Final autonomous game state](docs/evidence/overnight-rmS3PR/game-RvrpZt/beacon.png)
- [Scoring defect reproduction](docs/evidence/overnight-rmS3PR/game-RvrpZt/G1.png)
- [Restart defect reproduction](docs/evidence/overnight-rmS3PR/game-RvrpZt/G2.png)

The remaining eight overnight gameplay inspections used deterministic local checks. The scoring defect was not one of the two overnight repair candidates.

## Separate interruption-recovery demonstration

Run `overnight-gqThqy` was deliberately interrupted during a resilience inspection.

After restarting, DawnForge restored its saved checkpoint, preserved the completed UI inspection, retried the incomplete inspection and completed the remaining stages.

| Metric                | Recorded result |
| --------------------- | --------------: |
| Recovery events       |               1 |
| Completed cycles      |               1 |
| Completed inspections |               3 |
| Unique findings       |              11 |
| Failures              |               0 |
| Operating time        |  64.302 seconds |
| Downtime              | 106.247 seconds |

This demonstrates checkpoint-based crash recovery separately from both six-hour overnight runs.

## Historical execution

The original six-hour run, `overnight-d9s6oE`, operated for six hours and five minutes at revision `9436589`.

It completed nine cycles and 27 inspections, identified 11 unique findings and generated two independently verified repair candidates. It finished as `completed-with-errors` following one rejected model response.

The original autonomous gameplay episode collected three energy cells and recorded a final score of 500 instead of 300.

This run predates Milestone 8. Its original logs, summary and Morning Report are preserved for transparency.

## Architecture

| Component           | Role                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Omega               | Agent orchestration, allowlisted tool selection, gameplay decisions and scoped repair delegation.                      |
| Tirion              | Coding worker that implements supported repairs in detached Git worktrees.                                             |
| Playwright and axe  | Browser inspection, accessibility checks, controlled fault injection, gameplay execution and independent verification. |
| SQLite              | Independent booking integrity verification and overnight run ownership coordination.                                   |
| SonarQube Cloud     | Live static-analysis findings and code-quality gates.                                                                  |
| GitHub              | Protected pull request workflow requiring the official SonarCloud check before merging.                                |
| DawnForge scheduler | Scheduled execution, persistent checkpoints, request budgets, deduplicated findings and recovery.                      |
| Dashboard           | Local evidence review, repair approval and Morning Report export.                                                      |

## Quick start

Run from the repository root. Requirements: Node.js 22.18 or later, npm, Git and Playwright's Chromium headless shell.

The examples use Windows PowerShell. Replace `npm.cmd` and `npx.cmd` with `npm` and `npx` in a POSIX shell.

```powershell
npm.cmd ci
npx.cmd playwright install chromium --only-shell
npm.cmd run resilience:local
npm.cmd run game -- local
npm.cmd run dashboard
```

These commands do not call a model.

Open the full private dashboard link printed in the terminal. Do not share this link.

The dashboard supports local testing presets without model requests.

To play Beacon Run manually:

```powershell
npm.cmd run game -- serve
```

To inspect an authorized loopback application without models:

```powershell
npm.cmd run scan -- <loopback-url>
```

### Authentication for live features

Install the Omega CLI (`@future-agi/omega`, tested with `1.5.0`) on `PATH`.

```powershell
omega.cmd auth status
omega.cmd setup
```

Use setup if the model provider is not connected. For live repairs, install Tirion and sign in with its configured provider.

No `.env` file is required for the demonstrated configuration. Keep credentials in the CLIs or authorized process environment, not in the repository.

```powershell
npm.cmd run smoke
npm.cmd run inspect
```

### Autonomous gameplay

```powershell
npm.cmd run game -- live --actions 16 --requests 16 --timeout-ms 240000
```

### Six-hour overnight execution

The following command matches the latest recorded overnight configuration:

```powershell
npm.cmd run overnight -- --duration 365m --interval 45m --engines all --game-actions 16 --game-timeout 4m --max-model-requests 80 --max-repairs 2 --sonar inspect
```

Live commands may consume model-provider allowance.

### SonarQube inspection

```powershell
npm.cmd run sonar -- inspect
```

This read-only command queries SonarQube Cloud and does not require model requests. See [docs/sonarqube.md](docs/sonarqube.md) for the separate proposal and PR verification workflow.

### Resume or inspect saved execution

```powershell
npm.cmd run overnight:status -- overnight-rmS3PR
```

For an interrupted run, follow the resume procedure in the [technical guide](docs/technical-guide.md).

Historical status commands require the corresponding local artifacts.

## Game Playtester: scope and limitations

Omega receives a text representation of the rendered board, cell count, score and game phase — not hidden game state or source code.

It chooses from six allowed actions: up, down, left, right, pause or restart. The host enforces action, request and time limits.

Deterministic probes and independent replays are separate from autonomous model decisions. They verify scoring, restart behavior, paused movement, board state, responsive layout and browser errors.

Coverage is currently limited to the built-in Beacon Run browser game. DawnForge is not a universal game-playing or arbitrary online-game testing agent.

## Verified repair and human approval

DawnForge binds repair plans to supported findings and source evidence.

Tirion edits an allowlisted file in an isolated Git worktree. An independent verifier checks the resulting patch against relevant browser or regression checks.

A passing verification receipt does not automatically apply a patch. Candidates remain subject to an explicit developer decision.

The application checks the base revision, source evidence, patch hash, execution receipts and target file before allowing supported repair application.

For SonarQube candidates, the Cloud or PR quality gate is separately verified. A passing gate is not equivalent to developer approval.

DawnForge does not automatically commit, push or merge code.

## Tests and security boundaries

```powershell
npm.cmd run typecheck
npm.cmd test
```

The test suite covers browser inspection, network resilience, model-response validation, repair gates, checkpoint recovery, dashboard behavior, game replay and SonarQube integration.

- **Coverage:** Website crawling is limited to authorized loopback HTTP(S) targets. Network fault injection runs against the bundled demonstration application with synthetic data.
- **Recovery:** Saved checkpoints preserve completed evidence and budgets. An interrupted inspection can be retried within its limits; uncertain repairs are not automatically repeated.
- **Budget controls:** Model-request limits, bounded gameplay episodes and repair limits prevent uncontrolled autonomous execution.
- **Privacy:** The dashboard is loopback-only and single-user. Private session links, credentials and unreviewed artifacts must not be published.
- **Repair isolation:** Detached worktrees and allowlisted edits restrict repair scope but are not a sandbox for untrusted repositories.

Reviewed evidence is published under [docs/evidence](docs/evidence/) and [runs](runs/).

The complete `artifacts/` and `.dawnforge-sonar/` directories are Git-ignored. A fresh clone can reproduce the demonstrations, but it will not automatically contain the historical dashboard state.

## AI tools used

- **Tirion:** Primary development and automated repair worker.
- **Omega:** Agent orchestration, autonomous testing, gameplay and SonarQube repair delegation.
- **ChatGPT:** Project planning, development guidance and documentation.
- **Google Gemini:** Three-second logo animation for the demo video.

## Documentation

- [Technical guide](docs/technical-guide.md)
- [SonarQube Cloud integration](docs/sonarqube.md)
- [Submission evidence](docs/evidence/)

## License

DawnForge is released under the [MIT License](LICENSE).

Built for the WeMakeDevs Night Shift Hackathon.
