import { parseReActText, ReActParseError, REACT_MAX_RESPONSE_CHARS } from "@future-agi/omega-core";

export type Phase = "selection" | "analysis";
const maxAttempts = 3;

function unfence(value: string) {
  const text = value.trim();
  if (!text.startsWith("```") || !text.endsWith("```")) return text;
  const newline = text.indexOf("\n");
  return newline > 0 && /^```\w*$/.test(text.slice(0, newline).trim())
    ? text.slice(newline + 1, -3).trim() : text;
}

export function validateReply(raw: string, phase: Phase, tools: string[]) {
  return checkedReply(raw, phase, tools).text;
}

// The CLI spec can select a tool, or answer the board observation with its exact name.
// Only gameplay accepts both envelopes; neither permits arguments or a second choice.
export function gameToolName(raw: string, tools: string[]) {
  const { text, step } = checkedReply(raw, "game", tools);
  const name = step.kind === "action" ? step.tool : text.slice("Final Answer:".length).trim();
  if (!tools.includes(name)) throw new ReActParseError("unknown_tool", raw.length);
  return name;
}

// Preflight the actual reply, never manufacture an action or substitute missing arguments.
// Omega's general ReAct parser also accepts blank inputs, strings and multiple steps.
function checkedReply(raw: string, phase: Phase | "game", tools: string[]) {
  if (raw.length > REACT_MAX_RESPONSE_CHARS) throw new ReActParseError("too_long", raw.length);
  const text = unfence(raw.replaceAll("\r\n", "\n"));
  const step = parseReActText(text, tools);
  if (phase === "analysis" || (phase === "game" && step.kind === "final")) {
    if (step.kind !== "final") throw new ReActParseError("too_many_steps", raw.length);
    if (!step.answer.trim() || !/^Final Answer:/i.test(text) ||
        /\n[ \t]*(?:Final Answer|Action Input|Observation):/i.test(text)) {
      throw new ReActParseError("no_action_or_final", raw.length);
    }
    return { text, step };
  }
  if (step.kind !== "action") throw new ReActParseError("no_action_or_final", raw.length);
  const [action, ...rest] = text.split("\n");
  const input = rest.join("\n").trim();
  if (!/^Action:/i.test(action) || !/^Action Input:/i.test(input) || Object.keys(step.input).length !== 0) {
    throw new ReActParseError("invalid_action_input", raw.length);
  }
  // All DawnForge tools have an empty-object schema. Require that exact JSON value,
  // including when fenced, with no second action, trailing prose or predicted observation.
  const json = unfence(input.slice("Action Input:".length));
  if (!/^\{[ \t\n\r]*\}$/.test(json)) throw new ReActParseError("invalid_action_input", raw.length);
  return { text, step };
}

export interface ReplyFailure {
  phase: Phase;
  code: ReActParseError["code"];
  attempt: number;
  retrying: boolean;
  characters: number;
}

export async function requestReply(
  phase: Phase, tools: string[], ask: (instruction: string) => Promise<string>,
  record: (failure: ReplyFailure) => void | Promise<void>,
) {
  const format = phase === "selection"
    ? "Select the requested available tool. Output only two lines: Action: followed by its name, then Action Input: {}. Stop immediately after the closing brace."
    : "The tool has already run. Use its observation. Reply only with Final Answer: followed by the requested analysis. Do not request another action.";
  for (let attempt = 1; ; attempt++) {
    // Transport and authentication failures are not malformed replies. Never replay them here.
    const raw = await ask(attempt === 1 ? format : `The previous reply failed format validation. ${format}`);
    try {
      return validateReply(raw, phase, tools);
    } catch (error) {
      if (!(error instanceof ReActParseError)) throw error;
      const retrying = attempt < maxAttempts;
      await record({ phase, code: error.code, attempt, retrying, characters: raw.length });
      if (!retrying) throw new ReActParseError(error.code, raw.length, attempt);
    }
  }
}
