import assert from "node:assert/strict";
import { test } from "node:test";
import { ReActParseError, REACT_MAX_RESPONSE_CHARS } from "@future-agi/omega-core";
import { requestReply, validateReply, type ReplyFailure } from "../src/omega-reply.ts";

// Parser inputs only. These tests never create a tool result, call an agent or write a run receipt.
const tools = ["inspect_ui"];
const prefix = "Action: inspect_ui\nAction Input: ";

test("selection requires a single offered action and an explicit empty JSON object", () => {
  const plain = `${prefix}{}`;
  assert.equal(validateReply(plain, "selection", tools), plain);
  assert.equal(validateReply("```text\r\nAction: inspect_ui\r\nAction Input: {}\r\n```", "selection", tools), plain);
  const multiline = `${prefix}\n\`\`\`json\n{\n}\n\`\`\``;
  assert.equal(validateReply(multiline, "selection", tools), multiline);
  for (const input of ["", "{", "null", "false", "[]", "1", '"{}"', "text", '{"url":"local"}',
    '{"__proto__":{}}', "{} trailing", "{}\nObservation: unexpected", `{}\n${plain}`, "{}\nFinal Answer: premature"]) {
    assert.throws(() => validateReply(prefix + input, "selection", tools), ReActParseError);
  }
  for (const text of ["Action: inspect_ui", "Final Answer: premature", "Action: other\nAction Input: {}",
    "x".repeat(REACT_MAX_RESPONSE_CHARS + 1)]) {
    assert.throws(() => validateReply(text, "selection", tools), ReActParseError);
  }
});

test("malformed input allows two retries, never replays rejected text or logs its contents", async () => {
  const events: ReplyFailure[] = [];
  const instructions: string[] = [];
  const invalid = `${prefix}{private-marker`;
  await assert.rejects(requestReply("selection", tools, async instruction => {
    instructions.push(instruction);
    return invalid;
  }, event => { events.push(event); }), { code: "invalid_action_input", attempts: 3 });
  assert.equal(instructions.length, 3);
  assert(instructions[1].includes("failed format validation"));
  assert(!instructions.join("").includes("private-marker"));
  assert.deepEqual(events, [1, 2, 3].map(attempt => ({
    phase: "selection", code: "invalid_action_input", attempt, retrying: attempt < 3, characters: invalid.length,
  })));
});

test("analysis retries only the answer, rejecting repeated actions and empty answers", async () => {
  const events: ReplyFailure[] = [];
  const inputs = [`${prefix}{}`, "Final Answer:", "Final Answer: analysis text"];
  const text = await requestReply("analysis", tools, async instruction => {
    assert(instruction.includes("already run"));
    return inputs.shift()!;
  }, event => { events.push(event); });
  assert.equal(text, "Final Answer: analysis text");
  assert.deepEqual(events.map(e => e.code), ["too_many_steps", "no_action_or_final"]);
});

test("transport failures are not retried or reported as bad model syntax", async () => {
  let calls = 0;
  const failure = new Error("transport error");
  await assert.rejects(requestReply("selection", tools, async () => {
    calls++;
    throw failure;
  }, () => assert.fail("unexpected parse diagnostic")), failure);
  assert.equal(calls, 1);
});
