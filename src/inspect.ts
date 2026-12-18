import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agent, runAgent, tool } from "@future-agi/omega-sdk";
import { startDemo } from "../demo/site.ts";
import { inspectSite, type Inspection } from "./engine.ts";
import { cli, model, omegaFailure } from "./omega.ts";

// Bind the destination in the host. The model cannot provide URLs, scripts or paths.
const demo = await startDemo();
let inspection: Inspection | undefined;
let started = false;
const inspect = tool({
  name: "inspect_ui",
  description: "Inspect the local demo in Chromium at three sizes. Return recorded UI defects. No arguments.",
  async execute() {
    if (started) throw new Error("Only one inspection per run is allowed.");
    started = true;
    inspection = await inspectSite(demo.url);
    const { directory, report } = inspection;
    console.log(`${report.pages.length} page captures, ${report.findings.length} findings: ${directory}`);
    // Keep screenshots and full traces on disk. The model only needs compact evidence.
    return report.findings.map(({ id, url, kind, severity, rule, selector, viewport, detail, target }) => ({
      id, page: new URL(url).pathname, kind, severity, rule: rule ?? null, selector,
      viewport: viewport.name, detail: detail.split("\n")[0], target: target ? new URL(target).pathname : null,
    }));
  },
});

const inspector = agent({
  name: "DawnForge UI inspection",
  model: model.id,
  tools: [inspect],
  instructions: "Call inspect_ui once with {}. After the observation, group repeated defects across widths, " +
    "rank them by user impact and explain what to check first. Cite recorded IDs like F1 for each group. " +
    "Use only the evidence in the observation. Do not claim repairs or invent results.",
});

try {
  const result = await runAgent(inspector, "Inspect the local demo and analyze the observed defects.", {
    providers: [model], maxTurns: 2, onTurnLimit: "error", modelRetry: false,
  });
  const [call] = result.toolResults;
  if (!inspection || result.toolResults.length !== 1 || !call?.ok || call.name !== inspect.name) {
    throw new Error("Missing successful inspection call.");
  }
  const analysis = result.content;
  if (typeof analysis !== "string" || !analysis.trim()) throw new Error("No model analysis.");
  const cited = analysis.match(/\bF\d+\b/g) ?? [];
  const ids = new Set(inspection.report.findings.map(f => f.id));
  if ((ids.size && !cited.length) || cited.some(id => !ids.has(id))) throw new Error("Invalid evidence references.");
  const receipt = {
    traceId: result.traceId, tool: call.name, callId: call.id, completedAt: new Date().toISOString(), analysis,
  };
  await writeFile(join(inspection.directory, "analysis.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log(`Omega analysis (${result.traceId}):\n${analysis}`);
} catch (error) {
  console.error(`Inspection run failed: ${omegaFailure(error)}.`);
  console.error(inspection ? "Omega analysis failed validation or execution; the inspection is saved."
    : started ? "Inspection failed. Check Chromium installation and run npm test."
    : "Omega did not call inspect_ui. Check omega.cmd auth status and model access.");
  process.exitCode = 1;
} finally {
  await Promise.all([demo.close(), cli.close()]);
}
