import { cli } from "../omega.ts";
import { analyzeRun } from "./analysis.ts";
import { savedRun } from "./evidence.ts";

try {
  const [input, ...extra] = process.argv.slice(2);
  if (!input || extra.length) throw new Error("Expected one saved run");
  const directory = await savedRun(input);
  if (!await analyzeRun(directory)) {
    console.error("The saved report is intact. Repeat this analysis-only command to retry.");
    process.exitCode = 1;
  }
} catch {
  console.error("Analysis failed. Supply a complete artifacts/resilience-<run> directory or its inspection.json. " +
    "Check the report, any existing analysis and write permissions. No browser inspection was started.");
  process.exitCode = 1;
} finally {
  await cli.close();
}
