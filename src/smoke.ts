import { McpStdioClient, providerMessageText, withTextToolCalling } from "@future-agi/omega-core";
import { agent, runAgent, tool } from "@future-agi/omega-sdk";

// Let the CLI handle its saved login. Only the fixed command goes through cmd.exe;
// the model request and response travel over stdio, never through the shell.
const windows = process.platform === "win32";
const cli = new McpStdioClient({
  command: windows ? "cmd.exe" : "omega",
  args: [
    ...(windows ? ["/d", "/c", "omega.cmd"] : []),
    "mcp", "serve", "--spec", "src/model.agent.json", "--backend", "openai", "--tool-name", "choose_tool",
  ],
  env: {
    ...process.env.USERPROFILE && { USERPROFILE: process.env.USERPROFILE },
    ...process.env.OMEGA_HOME && { OMEGA_HOME: process.env.OMEGA_HOME },
    ...process.env.OMEGA_PROFILE && { OMEGA_PROFILE: process.env.OMEGA_PROFILE },
    ...process.env.OMEGA_OPENAI_MODEL && { OMEGA_OPENAI_MODEL: process.env.OMEGA_OPENAI_MODEL },
    OMEGA_MODEL_RETRY: "off",
  },
  requestTimeoutMs: 60_000,
});

const model = withTextToolCalling({
  id: "omega-cli-openai",
  supports: ["text"],
  async generate({ messages, signal }) {
    const input = messages.map(message => providerMessageText(message).text).join("\n\n");
    const reply = await cli.callTool("choose_tool", { input }, { signal });
    const part = reply.content?.[0];
    if (reply.isError || !part || typeof part !== "object" || !("text" in part) || typeof part.text !== "string") {
      throw new Error("Omega did not return a model answer.");
    }
    return { content: part.text };
  },
}, { maxParseRetries: 0 });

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
} catch {
  // Raw provider errors can include request details. Never dump them or the CLI's stderr.
  console.error("Smoke failed: Omega could not complete the run. Check omega.cmd auth status and model access.");
  process.exitCode = 1;
} finally {
  await cli.close();
}
