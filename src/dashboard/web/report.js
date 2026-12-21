import { api, box, h, span, badge, note, panel, heading, row, code, date, timestamp, duration, title, label,
  disclosure, evidenceURL } from "./ui.js";

import { sonarReport } from "./sonar.js";

const stages = { sonar: "SonarQube Cloud inspection", ui: "UI & accessibility", resilience: "Network resilience", game: "Beacon Run playtesting", beacon: "Beacon Run repair", duplicate: "Duplicate booking repair", overflow: "Mobile layout repair" };
const events = { "run.started": "Run started", "cycle.started": "Cycle started", "cycle.completed": "Cycle completed",
  "model.skipped": "Model call skipped", "model.failed": "Model request failed", "run.recovered": "Run resumed",
  "interval.elapsed": "Scan interval elapsed", "scan.retry": "Inspection retry", "run.completed-with-errors": "Run completed with errors" };

export function timeline(run, action) {
  const entries = action ? run.events.filter(e => !e.event.includes("elapsed")).slice(-6).reverse() : run.events;
  const list = h("ol", "timeline", entries.map(e => {
    const stage = stages[e.stage];
    const name = events[e.event] || label(e.event.replace("stage.", "").replaceAll(".", " "));
    const subject = stage ? `${stage} · ${name}` : name;
    const info = [e.reason, e.artifact, e.traceId && `Omega ${e.traceId}`, e.workerId && `Tirion ${e.workerId}`].filter(Boolean);
    return h("li", "", code(timestamp(e.time)), span(`marker ${e.event.split(".").at(-1)}`),
      box("event", h("strong", "", subject), info.length > 0 && span("muted", info.join(" · "))),
      span("cycle", e.cycle ? `Cycle ${e.cycle}` : "Run"));
  }));
  return panel(heading("Execution timeline", action || span("muted", "Local time")),
    entries.length ? list : note("No recorded events yet."));
}

const recommendations = new Map([
  ["game-score", "Ensure a repeat visit cannot award points for an already collected cell; replay the recorded inputs."],
  ["game-restart", "Reset inventory, score and player position when a new game starts."],
  ["duplicate-submission", "Preserve the request key after a dropped response and verify that a retry leaves one booking for the intent."],
  ["image-alt", "Give informative images descriptive alternative text, or mark decorative images with an empty alternative."],
  ["frozen-loading", "Release the busy state when retries are exhausted and let the user try again."],
  ["recovery-failure", "Verify that a pending booking can recover after reconnecting without creating a second reservation."],
  ["lost-form-data", "Keep draft fields intact when the server returns an error."],
  ["broken-navigation", "Correct the destination and rerun the link check."],
  ["runtime", "Reproduce the exception and fix its source before rescanning."],
  ["overflow", "Keep the element within the mobile viewport and retest its visible text."],
  ["clipped-text", "Allow the full text to wrap or grow and recheck the affected widths."],
]);
const severities = ["critical", "serious", "moderate", "minor"];
const count = (n, label) => `${n} ${label}${n === 1 ? "" : "s"}`;

function priority(run) {
  // The report ranks by recorded severity; prefer recurring issues among equal severities.
  return [...run.findings].sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity) || b.cycles - a.cycles);
}

function evidenceGallery(run, ranked) {
  const selected = new Set();
  const choices = [];
  for (const f of ranked) {
    const index = f.evidence.findIndex(e => !selected.has(e.screenshot));
    if (index < 0) continue;
    selected.add(f.evidence[index].screenshot);
    choices.push({ f, index, frame: box("report-capture", note("Loading capture…")) });
    if (choices.length === 2) break;
  }
  return { choices, section: choices.length ? panel(heading("Selected evidence"), box("pair", choices.map(({ f, index, frame }) => {
    const e = f.evidence[index];
    return h("figure", "report-figure", frame, h("figcaption", "muted", `${title(f)} · Cycle ${e.cycle} · ${label(e.viewport)} · ${e.id}`));
  }))) : null };
}

async function loadCaptures(run, choices, offline) {
  await Promise.all(choices.map(async ({ f, index, frame }) => {
    let url;
    try {
      const blob = await api(`${evidenceURL(run, f, index)}/image`);
      if (!(blob instanceof Blob) || blob.type !== "image/png" || blob.size > 4 * 1024 * 1024) throw new Error("Unsupported capture");
      url = URL.createObjectURL(blob);
      const img = h("img");
      img.alt = `${label(f.evidence[index].viewport)} inspection of ${f.page} for ${title(f)}`;
      img.src = url;
      await img.decode();
      if (offline) {
        img.src = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
      }
      frame.replaceChildren(img);
    } catch {
      frame.replaceChildren(note("Screenshot unavailable or too large; see the evidence index."));
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }));
}

function buildReport(run, repairs, offline) {
  const jobs = [...new Set(run.repairs)].map(id => repairs.find(r => r.id === id && !r.unreadable) || { id, status: "unavailable" });
  const ranked = priority(run);
  const verified = jobs.filter(r => r.passed).length;
  const outcomes = new Map();
  for (const job of jobs) outcomes.set(job.status, (outcomes.get(job.status) ?? 0) + 1);
  const failures = run.events.filter(e => e.event.endsWith("failed")).length;
  const recovered = run.events.filter(e => e.event.endsWith("recovered")).length;
  const executive = panel(heading("Executive summary", badge(run.status)),
    note(`${date(run.startedAt)} · ${run.id} · ${run.branch} @ ${run.head.slice(0, 8)}`),
    h("p", "lead", `${count(run.inspectionsCompleted, "completed inspection")} across ${count(run.completedCycles, "completed cycle")}. ` +
      `${count(run.uniqueFindings, "unique finding")}; ${run.recurringFindings} recurred across cycles. ` +
      (ranked.length ? `Highest recorded severity: ${ranked[0].severity}.` : "No findings recorded.")),
    run.games?.length > 0 && note(`Beacon Run: ${run.games.filter(s => s.mode === "omega" && s.outcome === "objective").length} autonomous objectives completed, ` +
      `${run.games.filter(s => s.mode === "omega" && s.outcome === "budget").length} stopped at budget, ` +
      `${run.games.filter(s => s.outcome === "local-only").length} deterministic-only episodes.`),
    box("summary-badges cluster", severities.map(s => badge(s, `${ranked.filter(f => f.severity === s).length} ${s}`))),
    note(`${count(failures, "failure event")} · ${count(recovered, "recovery event")} · ${duration(run.elapsedMs)} operating time · ${duration(run.downtimeMs)} downtime`));
  const impact = panel(heading("Priority findings & recommended actions"), ranked.length ? ranked.slice(0, 3).map(f =>
    box("report-item", box("split", h("h3", "", title(f)), badge(f.severity)),
      note(`${f.page}${f.selector ? ` · ${f.selector}` : ""} · ${count(f.cycles, "affected cycle")}`),
      h("p", "", recommendations.get(f.rule ?? f.kind) ?? "Review the recorded reproduction steps, address the finding and re-run the inspection."))) : note("No recorded findings to action."));
  const gallery = evidenceGallery(run, ranked);
  const decisions = panel(heading("Repair outcomes"), jobs.length ? [
    h("p", "", `${verified} of ${jobs.length} recorded repair jobs passed verification at the time. A pass does not apply a patch.`),
    box("summary-badges cluster", [...outcomes].map(([status, total]) => badge(status, `${total} ${status}`))),
    jobs.map(r => box("report-item", box("split", h("h3", "", r.file || r.id), badge(r.status)),
      note(r.passed ? "Historical verification passed." : "No passing verification recorded."),
      disclosure("Repair artifact details", code(`artifacts/${r.id}`), r.digest && row("Patch SHA-256", code(r.digest)))))
  ].flat() : note("No repair jobs were recorded for this run."));
  const index = panel(heading("Technical details"), note("Expand the evidence index and timeline for complete local references."),
    disclosure(`Evidence index · ${count(ranked.length, "finding")}`, ranked.map(f => box("report-item",
      box("split", h("h3", "", title(f)), badge(f.severity)), note(`${f.page} · ${f.selector || f.scenario || f.rule || f.kind}`),
      h("ul", "references", f.evidence.map(e => h("li", "", `Cycle ${e.cycle} · ${e.id} · ${e.viewport}`,
        box("", code(e.inspection)), box("", code(e.screenshot)), e.trace && box("", code(e.trace)))))))),
    disclosure(`Execution timeline · ${count(run.events.length, "event")}`, timeline(run)),
    disclosure("Run settings and revision", row("Commit", code(run.head)), row("Duration / interval", `${duration(run.durationMs)} / ${duration(run.intervalMs)}`),
      row("Repair / model request limits", `${run.maxRepairs} / ${run.maxModelRequests}`),
      row("Checkpoint", code(`artifacts/${run.id}/checkpoint.json`)), row("Event log", code(`artifacts/${run.id}/events.jsonl`))));
  return { article: h("article", "stack report", executive, impact, gallery.section, decisions, sonarReport(run.sonar), index),
    ready: loadCaptures(run, gallery.choices, offline) };
}

export function report(run, repairs) {
  return buildReport(run, repairs, false).article;
}

// Offline export embeds only bounded, decoded PNGs from the protected evidence route, never markup from artifacts.
export async function download(run, repairs) {
  const doc = document.implementation.createHTMLDocument(`DawnForge · ${run.id}`);
  doc.documentElement.lang = "en";
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const viewport = doc.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  const css = await fetch("/style.css");
  if (!css.ok) throw new Error("Report styles unavailable.");
  doc.head.prepend(charset, policy, viewport);
  doc.head.append(h("style", "", await css.text()));
  const { article, ready } = buildReport(run, repairs, true);
  await ready;
  doc.body.className = "export";
  doc.body.append(h("main", "", h("h1", "", "DawnForge · Morning report"), article));
  const link = h("a");
  link.download = `dawnforge-${run.id}.html`;
  link.href = URL.createObjectURL(new Blob(["<!doctype html>", doc.documentElement.outerHTML], { type: "text/html" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
