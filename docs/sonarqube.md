# Milestone 8: SonarQube Cloud

This integration was added after the published six-hour run. Its checkpoint,
morning report, and other evidence do not contain SonarQube inspections. With
SonarQube disabled, the existing engines, options, budgets, recovery, and repair
approval routes are unchanged.

## Inspect without models

```powershell
npm.cmd run sonar -- inspect
```

This reads project `YADHUKISHANTR_DawnForge` from `https://sonarcloud.io` and
saves a new record in the ignored `.dawnforge-sonar/` directory. It lists ranked
open/confirmed issues with key, severity, rule, path, line/range, and message;
the displayed **main** gate belongs to the reported main analysis ID, not to a
repair. `eligibleAtHead` is a scope preview, not an Omega decision or evidence
that a worker ran. The dashboard's **SonarQube** page reads saved records only.

Only fixed HTTPS GET endpoints are used; there are no redirects, issue
transitions, suppressions, uploads, or automatic retries. The client bounds each
request to 8 seconds, each body to 2 MB, and each inspection to 300 issues (up to
six requests). Truncated or inconsistent snapshots cannot drive a repair.
Anonymous Browse is the default. If Browse requires authentication, inject a
least-privilege token in the `DAWNFORGE_SONAR_TOKEN` process environment. Do not put
it on the command line, in source, or in evidence. It is sent only as a Bearer
header to SonarQube Cloud, never passed to Omega or Tirion. On 429, wait before
trying again; an outage, failed authentication, or malformed response is not a
pass.

## Propose one local repair (model use)

```powershell
npm.cmd run sonar -- propose --issue ISSUE_KEY
```

Use this only after reviewing the inspection and authorizing live model use.
`--all-supported` lets Omega choose from all eligible issues. Both forms make at
most **1 Omega model request and 10 Tirion model requests**. Omega can defer or
invoke a single zero-argument, host-scoped tool. Its trace and tool call IDs are
recorded. Tirion's structured execution receipt must show real successful tool
use; a patch without that receipt is not a verified candidate.

If selection fails, see `omega-failure.json` in the new inspection directory.
It records the failed phase, request count, recognized error codes, whether an
SDK tool failed, and whether delegation reached the repair claim. It contains no
model reply, prompt, credentials, or worker error text. It is not a decision or
execution receipt. A failed selection does not trigger another model request.

The initial whitelist is intentionally one case: an open low-severity
`typescript:S7737` code smell on `src/engine.ts`, on the `inspectSite` scenario
parameter. The exact location and base must match the latest Cloud main analysis;
the target must be clean. The supported rewrite calls a small factory for a new
default object on each call. Other rules, locations, files (including
`src/omega.ts`), and risky findings are inspection-only. The verifier rejects
changes outside the exact rewrite, including unrelated edits within the same
file, additional staged/untracked/ignored files, mode changes and unsafe links.

The worker uses a detached Git worktree. An exclusive claim keyed by project,
issue, and base is recorded before handoff and is retained even after a crash.
DawnForge does not retry ambiguous handoffs. A separate verifier worktree checks
and applies the exact patch, then runs typechecking and the inspection, resilience,
and Omega reply regression suites against that tree. It uses the installed
local dependencies and does not pass SonarQube or model credentials to the
checks. The worktree/patch and inspection, Omega and Tirion receipts are bound
by the candidate record. The proposal stops after local verification with
**awaiting SonarQube analysis** and **awaiting developer approval**. No existing
Milestone 4 apply command or dashboard action can apply a SonarQube proposal.

## Verify the candidate in Cloud (human approval required)

1. Review the candidate record, local verification results, and `candidate.patch`
   SHA-256. If approved **for publishing**, create a separate worktree/branch
   `dawnforge-sonar/<lowercase-slug>` from the recorded base. Apply the exact
   patch and make a single commit with that base as its only parent. Do not modify
   the worker's saved worktree or add unrelated changes.
2. A developer must push the branch and open a PR. Configure the project's trusted
   CI/SonarQube scanner to analyze the candidate branch (not main) at that exact
   commit, with SCM revision reporting enabled. The verifier uses branch analysis
   history, which requires a plan/configuration that exposes that branch's
   history. An installation that analyzes **only** PRs, hides the revision, or
   has main-only automatic analysis will stay pending here. Configure PR analysis
   separately for GitHub's PR status check.
3. After scanning, run:

   ```powershell
   npm.cmd run sonar -- gate CANDIDATE_ID dawnforge-sonar/my-repair CANDIDATE_COMMIT_SHA
   ```

   The CLI validates the local branch ref, candidate commit's single parent and
   patch SHA-256, verification/worker/decision receipts, and report. It reads the
   Cloud branch's latest analysis, requires a non-main branch, the exact commit
   and an analysis timestamp after local verification, and requests the gate by
   **analysis ID**. It rechecks the analysis head after fetching the gate. Only
   `OK` passes. `ERROR`/`WARN` fail. Missing, stale, changed, unavailable, `NONE`,
   or mismatched results remain pending; the gate command exits nonzero in these
   cases. The dashboard displays recent recorded checks (up to 15 minutes, only
   while the local ref still matches). Recheck immediately before review; the
   dashboard snapshot is never merge authorization.

4. A green exact-commit result still says **awaiting developer approval**. Review
   the PR and verify that the PR check is green on its latest commit. Do not merge
   on a main-branch badge, the dashboard's cached result, or a manual override.

To enforce this in GitHub, bind the SonarQube Cloud project to the repository,
enable PR analysis and wait for Cloud to publish its real check on a PR. In the
repository's ruleset or branch protection for the target branch, require status
checks before merging. Select the exact SonarQube check name emitted by your
setup, with the expected GitHub App as its source if available. Also require your
independent test/typecheck job and the normal approvals, require the branch to
be up to date, and restrict bypasses. If your scanner setup does not publish a
PR check, configure a trusted required CI job to wait for the exact analysis's
quality gate and fail on an unavailable or non-passing result before enabling
merges. DawnForge does not configure the repository, publish or merge the PR, or
change issue state.

### Verify a PR-only SonarQube setup

PR verification is separate from `gate`. It reads GitHub's public REST API for
`YADHUKISHANTR/DawnForge`; it does not require credentials, run any models, or
mutate the PR. For the existing candidate and PR #8, run from the repository root:

```powershell
npm.cmd run sonar -- gate-pr candidate-f2636457d9bd8938e346e0fcce4eb92d074d29b90ba0fee3f58b3bc18d18f49a 8 51f6dd527ce3f5dbff5dd2506ca4a077bc6e965f
```

The command revalidates the same local candidate patch, base, local checks and
execution receipts as `gate`. It requires an open, non-draft PR from a local
`dawnforge-sonar/` branch at the exact candidate commit, targeting the same
repository's `main`. The PR base and current `main` must still equal the recorded
base. The public branch response must show protection enabled and the exact
`SonarCloud Code Analysis` check required for everyone from GitHub App ID 12526.
The latest check must be completed successfully on that commit, from App ID 12526
(`sonarqubecloud`), and explicitly associated with the same PR, head and base.
Checks predating local verification or PR creation, ambiguous or unavailable
responses, and changes observed during verification cannot pass.

The CLI exits nonzero for a non-pass and saves each GitHub verification separately
under `.dawnforge-sonar/pr-gates-<candidate-id>/`. The dashboard displays a recent
snapshot for up to 15 minutes and rechecks the local binding, but does not poll
GitHub. Re-run the command before reviewing or merging. A passing **SonarQube PR
quality gate** is not evidence of standalone branch analysis and never replaces
**awaiting developer approval** or GitHub's own merge controls.

## Overnight opt-in

Add `--sonar inspect` to an existing `overnight` or `overnight:dev` command. It
adds one read-only Cloud observation at the end of the first cycle and uses no
model requests or repair slots. The observation is recovered from its validated
checkpoint reference, with at most one retry for an interrupted read-only
attempt. SonarQube failures are recorded distinctly and do not stop later cycles.
No SonarQube repair runs overnight; use the separately bounded proposal command.
New morning report exports include the main analysis and inspection outcome for
opted-in runs. Older or opted-out runs say no SonarQube stage was recorded.

## Official API references

- [SonarQube Cloud Web API: host, authentication, and rate limits](https://docs.sonarsource.com/sonarqube-cloud/appendices/web-api)
- [Issue search](https://api-docs.sonarsource.com/content/cloud/v1/openapi/apiissues/api_issues_search)
- [Branch list](https://api-docs.sonarsource.com/content/cloud/v1/openapi/apiproject_branches/api_project_branches_list)
- [Analysis history](https://api-docs.sonarsource.com/content/cloud/v1/openapi/apiproject_analyses/api_project_analyses_search)
- [Quality gate by analysis ID](https://api-docs.sonarsource.com/content/cloud/v1/openapi/apiqualitygates/api_qualitygates_project_status)

The integration uses these documented v1 contracts, including the deprecated
quality-gate endpoint. If Cloud retires or changes a contract, the client fails
closed rather than substituting a project or main gate.

## Generated report duplication scope

The two exported Morning Reports share the same generated HTML template.

SonarQube Cloud's duplication exclusions (`sonar.cpd.exclusions`) are limited to:

- `docs/evidence/DawnForge-Morning-Report.html`
- `docs/evidence/DawnForge-Morning-Report-M8.html`

Both reports remain published and subject to other applicable analysis checks.
Application source files remain subject to duplication detection, and
the quality gate's 3% duplication threshold is unchanged.
