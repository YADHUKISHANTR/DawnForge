import { agent, tool } from "@future-agi/omega-sdk";
import { cli, model, omegaFailure, runInspectionTool } from "../omega.ts";
import { analyzeRun } from "./analysis.ts";
import { inspectResilience } from "./engine.ts";

let started = false;
let inspection: Awaited<ReturnType<typeof inspectResilience>> | undefined;
const inspect = tool({
  name: "inspect_resilience",
  description: "Exercise the private localhost booking demo under network faults. Compare UI with SQLite. No arguments.",
  async execute() {
    if (started) throw new Error("Only one resilience run per invocation is allowed");
    started = true;
    inspection = await inspectResilience();
    const { report, directory } = inspection;
    console.log(`${report.pages.length} cases, ${report.findings.length} findings: ${directory}`);
    return { cases: report.pages.length, findings: report.findings.length };
  },
});

const inspector = agent({
  name: "DawnForge booking resilience",
  model: model.id,
  tools: [inspect],
  instructions: "Call inspect_resilience exactly once with {}. Analysis runs separately using the saved evidence.",
  toolUseBehavior: "stop_on_first_tool",
});

try {
  const receipt = await runInspectionTool(inspector, "Run the local resilience inspection.", inspect.name);
  if (!inspection) throw new Error("Missing resilience inspection report.");
  if (!await analyzeRun(inspection.directory, receipt)) process.exitCode = 1;
} catch (error) {
  if (inspection) console.error("Inspection completed; analysis failed. Check the saved evidence and directory permissions.");
  else console.error(`Resilience inspection failed: ${omegaFailure(error)}.`, started
    ? "The browser run failed. Run npm run resilience:local for details."
    : "Omega did not call inspect_resilience. Check omega.cmd auth status and model access.");
  process.exitCode = 1;
} finally {
  if (inspection && process.exitCode) console.error(`Resume: npm.cmd run resilience:analyze -- ${inspection.directory}`);
  await cli.close();
}
