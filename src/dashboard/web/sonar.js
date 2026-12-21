import { api, box, badge, code, date, disclosure, h, heading, note, panel, row } from "./ui.js";

function issueList(issues) {
  return issues.length ? issues.map(issue => box("report-item",
    box("split", h("h3", "", issue.rule), badge("", issue.severity)),
    note(`${issue.file ?? "Project"}${issue.line ? `:${issue.line}` : ""} · ${issue.status} · ${issue.key}`),
    h("p", "", issue.message))) : note("No open issues returned.");
}

function inspection(data) {
  return [note(`${data.project} · fetched ${date(data.fetchedAt)} · ${data.issues.length} shown of ${data.total} open issues`),
    row("Main quality gate (not a candidate result)", data.mainGate ?? "Unavailable"),
    row("Main analyzed revision", code(data.analysis?.revision ?? "Unavailable")),
    data.truncated && note("The response reached the inspection cap. It was not eligible for repair."),
    disclosure("Fetched issues", issueList(data.issues))];
}

export function sonarReport(result) {
  return panel(heading("SonarQube Cloud"), !result ? note("No SonarQube stage was recorded for this run. Historical evidence is unchanged.") :
    !result.length ? note("The opt-in read-only stage has not run yet.") : result.map(record => box("report-item",
      row("Overnight scope", "Read-only inspection; no Omega or Tirion use"), row("Outcome", badge(record.status)),
      record.reason && note(record.reason), record.inspection && inspection(record.inspection),
      record.artifact && row("Inspection record", code(`.dawnforge-sonar/${record.artifact}`)))));
}

export function sonarView() {
  const result = box("stack", note("Loading saved SonarQube records…"));
  api("sonar").then(records => result.replaceChildren(
    panel(heading("Local SonarQube evidence"), note("Read-only dashboard · run the SonarQube CLI to fetch new issues or request a scoped proposal.")),
    ...(records.length ? records.map(record => {
      if (record.unreadable) return panel(heading(record.id), note("Incomplete or invalid record. No passing evidence displayed."));
      const { candidate, worker, decision } = record;
      return panel(heading(record.id), ...inspection(record.inspection),
        decision && disclosure("Omega decision", row("Outcome", decision.outcome), decision.reason && note(decision.reason),
          row("Selected issue", decision.issue), row("Trace ID", decision.traceId), row("Tool call ID", decision.callId)),
        worker && disclosure("Tirion execution receipt", row("Worker ID", worker.id), row("Session ID", worker.sessionId),
          row("Task outcome", `${worker.status} / ${worker.outcome ?? "unknown"}`), row("Model steps", worker.modelSteps)),
        candidate && box("report-item", row("Local checks", badge(candidate.local)), row("Standalone SonarQube branch analysis", badge(candidate.cloud)),
          row("Approval", badge(candidate.approval)), candidate.gate && [row("Analyzed candidate commit", code(candidate.gate.revision)),
            row("Analysis ID", candidate.gate.analysis?.id), row("Checked at", date(candidate.gate.checkedAt)),
            candidate.gate.reason && note(candidate.gate.reason)],
          row("SonarQube PR quality gate", candidate.prGate ? badge(candidate.prGate.state) : "No current PR verification"),
          candidate.prGate && disclosure("GitHub PR verification evidence", row("Pull request", `${candidate.prGate.repository} #${candidate.prGate.number}`),
            row("Candidate commit", code(candidate.prGate.revision)), row("Checked at", date(candidate.prGate.checkedAt)),
            candidate.prGate.checkId && row("Required check run / App", `${candidate.prGate.checkId} / ${candidate.prGate.app}`),
            candidate.prGate.reason && note(candidate.prGate.reason), note("Saved snapshot. Reverify before review; this is not merge approval.")),
          candidate.patch && disclosure("Proposed patch", row("SHA-256", code(candidate.patchSha256)), h("pre", "patch", candidate.patch))));
    }) : [note("No SonarQube records. Run npm.cmd run sonar -- inspect first.")]))).catch(() => {
    result.replaceChildren(note("Saved SonarQube records are unavailable."));
  });
  return result;
}
