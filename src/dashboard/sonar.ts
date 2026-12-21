import { lstatSync, realpathSync } from "node:fs";
import { parseInspection } from "../sonar/client.ts";
import { cachedGate, loadVerified } from "../sonar/gate.ts";
import { cachedPrGate } from "../sonar/pr-gate.ts";
import { readRecord, records, repairId } from "../sonar/storage.ts";

// No network or agent execution from the dashboard. Project records are read as bounded data, never markup.
export function sonarHistory() {
  const root = realpathSync.native(".");
  const entries = records(root).map(entry => ({ ...entry, stamp: lstatSync(entry.directory).mtimeMs }))
    .sort((a, b) => b.stamp - a.stamp);
  return [...entries.filter(e => repairId.test(e.id)).slice(0, 10), ...entries.filter(e => !repairId.test(e.id)).slice(0, 10)]
    .map(({ id, directory }) => {
      const read = (file: string) => {
        const bytes = readRecord(directory, file, true);
        return bytes && JSON.parse(bytes.toString("utf8"));
      };
      try {
        const inspection = parseInspection(read("inspection.json"));
        const d = read("decision.json");
        const w = read("tirion.json");
        const v = read("verification.json");
        let binding;
        if (v?.passed === true) binding = loadVerified(directory);
        let gate;
        try { if (binding) gate = cachedGate(root, directory, binding); } catch { /* Do not display an invalid cache as a pass. */ }
        return { id, inspection, decision: d && { outcome: d.outcome, issue: d.issue, reason: d.reason, traceId: d.traceId, callId: d.callId },
          worker: w && { id: w.id, sessionId: w.sessionId, status: w.status, outcome: w.outcome, modelSteps: w.modelSteps },
          candidate: repairId.test(id) ? { local: binding ? "local-verification-passed" : v?.passed === false ? "local-verification-failed" : "incomplete",
            patchSha256: binding?.patchSha256, patch: binding && readRecord(directory, "candidate.patch")!.toString("utf8"),
            cloud: gate?.state ?? "awaiting-sonarqube-analysis", gate, prGate: binding && cachedPrGate(root, directory, binding), approval: "awaiting-developer-approval" } : undefined };
      } catch { return { id, unreadable: true }; }
    });
}
