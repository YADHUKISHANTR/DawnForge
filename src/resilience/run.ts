import { inspectResilience } from "./engine.ts";

const { directory, report } = await inspectResilience();
console.log(`${report.pages.length} scenarios, ${report.findings.length} findings: ${directory}`);
for (const finding of report.findings) {
  console.log(`${finding.id} ${finding.profile}/${finding.scenario} [${finding.severity}] ${finding.kind}: ${finding.actual}`);
}
