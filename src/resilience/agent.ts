import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agent, runAgent, tool } from "@future-agi/omega-sdk";
import { cli, model, omegaFailure } from "../omega.ts";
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
    // Only synthetic demo observations go to Omega. Keep trace archives and database files local.
    return {
      cases: report.pages.map(({ profile, scenario, attempts, records, after, reconnected }) => ({
        profile, scenario, reconnected, ui: after.status, confirmation: after.confirmation,
        recordedIds: records.map(row => row.id), uniqueKeys: new Set(attempts.map(a => a.requestKey)).size,
        responses: attempts.map(a => ({
          browser: a.failure ?? a.status ?? null, server: a.upstreamStatus ?? null,
          droppedAfterCommit: a.committedBeforeDrop ?? null, delayMs: a.heldMs ?? null,
        })),
      })),
      findings: report.findings.map(({ id, kind, severity, scenario, expected, actual }) =>
        ({ id, kind, severity, scenario, expected, actual })),
    };
  },
});

const inspector = agent({
  name: "DawnForge booking resilience",
  model: model.id,
  tools: [inspect],
  instructions: "Call inspect_resilience exactly once with {}. After observing the results, rank the verified defects, " +
    "cite each recorded ID individually (F followed by its number), and explain the user impact. Compare retries, " +
    "server commits and UI with healthy controls. Faults alone are not defects. Do not claim repairs or invent evidence.",
});

try {
  const result = await runAgent(inspector, "Run the local resilience inspection and analyze the evidence.", {
    providers: [model], maxTurns: 2, onTurnLimit: "error", modelRetry: false,
  });
  const [call] = result.toolResults;
  if (!inspection || result.toolResults.length !== 1 || !call?.ok || call.name !== inspect.name) {
    throw new Error("Expected one successful inspection");
  }
  const analysis = result.content;
  if (typeof analysis !== "string" || !analysis.trim()) throw new Error("Missing analysis");
  const cited = new Set(analysis.match(/\bF\d+\b/g));
  const { report, directory } = inspection;
  if (cited.size !== report.findings.length || report.findings.some(f => !cited.has(f.id))) {
    throw new Error("Missing or unknown finding references");
  }
  const receipt = {
    traceId: result.traceId, tool: call.name, callId: call.id, completedAt: new Date().toISOString(), analysis,
  };
  await writeFile(join(directory, "analysis.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log(`Omega analysis (${result.traceId}):\n${analysis}`);
} catch (error) {
  console.error(`Resilience inspection failed: ${omegaFailure(error)}.`);
  console.error(inspection ? "Analysis unavailable or missing evidence references; the local report is saved."
    : started ? "The browser run failed. Run npm run resilience:local for details."
    : "Omega did not call inspect_resilience. Check omega.cmd auth status and model access.");
  process.exitCode = 1;
} finally {
  await cli.close();
}
