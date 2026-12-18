import { McpStdioClient, providerMessageText, ReActParseError, withTextToolCalling } from "@future-agi/omega-core";

// Map known errors to fixed labels. CLI stderr and provider bodies may contain secrets.
function classify(text: string) {
  if (/\b(401|403)\b|unauthorized|invalid_grant|expired|login required/i.test(text)) return "authentication rejected";
  if (/\b429\b|rate limit|quota|usage limit/i.test(text)) return "provider quota or rate limit";
  if (/\b(500|502|503|504)\b/.test(text)) return "model service unavailable";
  if (/fetch failed|ENOTFOUND|ECONN|EAI_AGAIN|TLS|certificate/i.test(text)) return "model connection failed";
  if (/timeout|timed out/i.test(text)) return "request timed out";
  if (/not recognized|ENOENT/i.test(text)) return "CLI or model spec not found";
  if (/not supported|unsupported model/i.test(text)) return "model not supported";
}

let failure: string | undefined;
export function omegaFailure(error: unknown) {
  if (error instanceof ReActParseError) return `invalid model response (${error.code})`;
  return failure ?? (error instanceof Error && classify(error.message) || "agent run failed");
}

// Let the CLI handle its saved login. Only the fixed command goes through cmd.exe;
// the model request and response travel over stdio, never through the shell.
const windows = process.platform === "win32";
export const cli = new McpStdioClient({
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
  stderr: text => { failure ??= classify(text); },
});

export const model = withTextToolCalling({
  id: "omega-cli-openai",
  supports: ["text"],
  async generate({ messages, signal }) {
    const input = messages.map(message => providerMessageText(message).text).join("\n\n");
    const reply = await cli.callTool("choose_tool", { input }, { signal });
    const part = reply.content?.[0];
    if (reply.isError || !part || typeof part !== "object" || !("text" in part) || typeof part.text !== "string") {
      failure = classify(JSON.stringify(part ?? null)) ?? (reply.isError ? "provider returned an error" : "empty model reply");
      throw new Error("Omega did not return a model answer.");
    }
    // Strip only an enclosing Markdown fence. Omega still parses and validates the actual call.
    const content = part.text.trim();
    const fenced = /^```\w*\s*\n([\s\S]*?)\n```$/.exec(content);
    return { content: fenced?.[1] ?? content };
  },
}, {
  maxParseRetries: 2,
  promptTemplate: [
    "Available tools: {tool_names}", "{tools}",
    "For a tool call return exactly two plain text lines. The first starts with 'Action: ' followed by the tool name.",
    "The entire second line must be exactly 'Action Input: {}' without quotes. No comments or Markdown. Stop there.",
    "After the tool result, reply with Final Answer: followed by your analysis, not another action.",
  ].join("\n"),
});
