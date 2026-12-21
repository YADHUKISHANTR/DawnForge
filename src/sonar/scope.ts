import { requireCheck } from "../repair/worktree.ts";
import { sonarProject, type Inspection, type Issue } from "./client.ts";

export const targetFile = "src/engine.ts";
const declaration = "export async function inspectSite(";
const parameter = "scenario: NetworkScenario";
const originalDefault = ' = { name: "baseline" }';
const factory = 'function defaultInspectionScenario(): NetworkScenario { return { name: "baseline" }; }';

// The one supported rewrite preserves a fresh default object on every invocation and changes no runtime path.
// This is a verifier oracle, not a patch generator: Tirion must independently make the scoped edit.
export function expectedSource(issue: Issue, before: string) {
  const location = issue.location;
  if (issue.project !== sonarProject || issue.file !== targetFile || issue.rule !== "typescript:S7737" ||
      issue.type !== "CODE_SMELL" || !["INFO", "MINOR"].includes(issue.severity) || issue.status !== "OPEN" ||
      !location || location.startLine !== issue.line || location.startLine !== location.endLine ||
      before.includes("defaultInspectionScenario")) return;
  const lines = before.split("\n");
  const index = location.startLine - 1;
  const line = lines[index];
  if (!line?.startsWith(declaration) || line.slice(location.startOffset, location.endOffset) !== parameter ||
      !line.slice(location.endOffset).startsWith(`${originalDefault},`) || before.indexOf(declaration) !== before.lastIndexOf(declaration)) return;
  const newline = line.endsWith("\r") ? "\r\n" : "\n";
  lines[index] = `${factory}${newline}${newline}${line.slice(0, location.endOffset)} = defaultInspectionScenario()${line.slice(location.endOffset + originalDefault.length)}`;
  return lines.join("\n");
}

export function eligibleIssues(report: Inspection, base: string, source: string) {
  return report.analysis?.revision === base && !report.truncated
    ? report.issues.filter(issue => expectedSource(issue, source) !== undefined) : [];
}

export function noArguments(input: unknown, sdkCallId?: string) {
  requireCheck(input && typeof input === "object" && !Array.isArray(input), "SonarQube choices do not accept arguments");
  const keys = Reflect.ownKeys(input);
  // Omega's registry adds its call ID to the execution input after model arguments have been validated.
  requireCheck(keys.length === 0 || (keys.length === 1 && keys[0] === "callId" && typeof sdkCallId === "string" &&
    Object.getOwnPropertyDescriptor(input, "callId")?.value === sdkCallId), "SonarQube choices do not accept arguments");
}

export function tirionTask(issue: Issue) {
  return `Solve SonarQube Cloud issue ${issue.key} (${issue.rule}) at ${targetFile}:${issue.line} in this detached worktree. ` +
    `Read only ${targetFile} and edit only this file via apply_patch. Immediately above the exported inspectSite declaration insert ` +
    `this exact one-line function and one blank line: ${factory} Replace only the scenario parameter's default with ` +
    `defaultInspectionScenario(). This preserves a fresh object per call. Preserve line endings and every other byte. ` +
    `Do not run shell, then_run, tests, or any other tools. Do not create files, stage, commit, push, suppress the rule, or touch the main checkout. ` +
    `Independent verification runs outside the worker.`;
}
