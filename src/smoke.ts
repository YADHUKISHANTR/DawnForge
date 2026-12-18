import { agent, runAgent, tool } from "@future-agi/omega-sdk";
import { cli, model, omegaFailure } from "./omega.ts";

const nodeVersion = tool({
  name: "node_version",
  description: "Read the Node.js version running this smoke test. Takes no arguments.",
  annotations: { readOnly: true },
  execute: () => process.version,
});

const smoke = agent({
  name: "DawnForge smoke",
  instructions: "Use node_version exactly once to determine the runtime version.",
  model: model.id,
  tools: [nodeVersion],
  toolUseBehavior: "stop_on_first_tool",
});

try {
  const result = await runAgent(smoke, "Which Node.js version is running?", {
    providers: [model],
    maxTurns: 1,
    modelRetry: false,
  });
  const [call] = result.toolResults;
  if (result.toolResults.length !== 1 || !call?.ok || call.name !== nodeVersion.name || call.content !== process.version) {
    console.error("Smoke failed: expected one successful node_version call with the current Node.js version.");
    process.exitCode = 1;
  } else {
    console.log(`Smoke passed: ${call.name} returned ${call.content}.`);
  }
} catch (error) {
  console.error(`Smoke failed: ${omegaFailure(error)}. Check omega.cmd auth status and model access.`);
  process.exitCode = 1;
} finally {
  await cli.close();
}
