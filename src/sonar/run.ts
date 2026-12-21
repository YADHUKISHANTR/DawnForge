import { basename } from "node:path";
import { cli, omegaFailure } from "../omega.ts";
import { git, projectRoot, RepairError, requireCheck } from "../repair/worktree.ts";
import { SonarError } from "./client.ts";
import { verifyGate } from "./gate.ts";
import { prNumber } from "./github.ts";
import { verifyPrGate } from "./pr-gate.ts";
import { recordDir, repairId } from "./storage.ts";
import { inspect, propose, requestBudget } from "./workflow.ts";
import { eligibleIssues, targetFile } from "./scope.ts";

const usage = "Usage: npm.cmd run sonar -- inspect | propose --issue ISSUE_KEY | propose --all-supported | gate CANDIDATE_ID BRANCH COMMIT | gate-pr CANDIDATE_ID PR_NUMBER COMMIT";
const [command, ...args] = process.argv.slice(2);
try {
  const root = await projectRoot();
  if (command === "inspect" && !args.length) {
    const { report, directory } = await inspect(root);
    const head = git(root, "rev-parse", "HEAD").trim();
    const eligibleAtHead = report.analysis?.revision === head && !git(root, "status", "--porcelain", "--", targetFile)
      ? eligibleIssues(report, head, git(root, "show", `${head}:${targetFile}`)).map(issue => issue.key) : [];
    console.log(JSON.stringify({ id: basename(directory), ...report, workspaceHead: head, eligibleAtHead }, null, 2));
  } else if (command === "propose" && (args.length === 2 && args[0] === "--issue" || args.length === 1 && args[0] === "--all-supported")) {
    console.log(`Request limits: ${requestBudget.omega} Omega + ${requestBudget.tirion} Tirion; no commit, push or merge.`);
    console.log(JSON.stringify(await propose(root, args[1]), null, 2));
  } else if (command === "gate" && args.length === 3) {
    const [id, branch, revision] = args;
    requireCheck(repairId.test(id), "Expected SonarQube candidate ID");
    const result = await verifyGate(root, recordDir(root, id), branch, revision);
    console.log(JSON.stringify(result, null, 2));
    if (result.state !== "sonarqube-quality-gate-passed") process.exitCode = 1;
  } else if (command === "gate-pr" && args.length === 3) {
    const [id, pull, revision] = args;
    requireCheck(repairId.test(id), "Expected SonarQube candidate ID");
    const number = Number(pull);
    requireCheck(/^[1-9]\d*$/.test(pull) && prNumber(number), "Expected a positive GitHub PR number");
    const result = await verifyPrGate(root, recordDir(root, id), number, revision);
    console.log(JSON.stringify(result, null, 2));
    if (result.state !== "sonarqube-pr-quality-gate-passed") process.exitCode = 1;
  } else requireCheck(false, usage);
} catch (error) {
  console.error(error instanceof SonarError || error instanceof RepairError ? error.message :
    command === "propose" ? `SonarQube proposal stopped: ${omegaFailure(error)}. Check local evidence.` : "SonarQube workflow stopped; check local evidence and Git state.");
  process.exitCode = 1;
} finally { if (command === "propose") await cli.close(); }
