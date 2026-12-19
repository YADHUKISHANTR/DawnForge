import { api, h, box, span, cluster, split, note, code, badge, heading, panel, duration, date, icon, svg, title,
  category, picture, button, select, label, empty, modal, open, row, evidenceURL } from "./ui.js";
import { timeline } from "./report.js";

const severities = ["critical", "serious", "moderate", "minor"];
function distribution(run, filter) {
  const chart = svg("svg", { viewBox: "0 0 120 120", "aria-hidden": "true" });
  const legend = box("legend");
  const total = run.findings.length;
  let offset = 0;
  for (const name of severities) {
    const count = run.findings.filter(f => f.severity === name).length;
    const pct = total ? count / total * 100 : 0;
    if (count) {
      const size = total === count ? 100 : pct - Math.min(1.25, pct / 4);
      chart.append(svg("circle", { cx: 60, cy: 60, r: 51, pathLength: 100, class: name,
        "stroke-dasharray": `${size} ${100 - size}`, "stroke-dashoffset": -offset }));
    }
    offset += pct;
    if (count || name !== "minor") legend.append(button(cluster(span(`swatch ${name}`), label(name), h("strong", "", count)),
      () => filter(name), "legend-item"));
  }
  return panel(heading("Severity breakdown"), box("distribution", box("ring", chart,
    box("ring-text", h("strong", "", total), span("muted", "Unique"))), legend));
}

function metric(glyph, name, value, detail, cls = "") {
  return box("metric", cluster(icon(glyph), name), h("strong", cls, value), span("muted", detail));
}
function findingButton(run, f, inspect) {
  return button([picture(`${evidenceURL(run, f, 0)}/image`, "", true),
    box("issue-copy", h("strong", "", title(f)), span("muted", category(f), " · ", code(f.page), f.selector && `  ${f.selector}`)),
    badge(f.severity), icon("next")], () => inspect(f), "issue");
}
export function overview(run, repairs, nav, inspect) {
  const queue = repairs.filter(r => r.status === "pending");
  const metrics = box("metrics", metric("clock", "Operating time", duration(run.elapsedMs), `${duration(run.downtimeMs)} downtime`, "tabular"),
    metric("refresh", "Completed cycles", run.completedCycles, `${run.inspectionsCompleted} inspections completed`),
    metric("findings", "Unique findings", run.uniqueFindings, `${run.recurringFindings} recurring across cycles`),
    metric("repairs", "Awaiting approval", queue.length, "Verified patches · all runs"));
  const link = (text, view) => button([text, icon("arrow")], () => nav(view), "link");
  const priority = panel(heading("Priority findings", link("View all", "findings")),
    run.findings.length ? run.findings.slice(0, 5).map(f => findingButton(run, f, inspect)) : empty("No findings recorded"));
  const recent = repairs.find(r => !r.unreadable && run.repairs.includes(r.id));
  const decision = panel(heading("Repair review", link("Repairs", "repairs")), recent ?
    box("spotlight", split(h("strong", "", title({ kind: recent.finding })), badge(recent.status)), code(recent.file)) :
    note("No repair candidates recorded for this run."));
  return [metrics, box("overview-grid", priority, box("stack", distribution(run, s => nav("findings", s)), decision)),
    timeline(run, link("Full timeline", "report"))];
}

export function explorer(run, inspect, initial) {
  const results = box("results");
  const count = span("muted");
  const categories = [...new Set(run.findings.map(category))];
  const search = h("input");
  search.type = "search";
  search.placeholder = "Search findings…";
  search.setAttribute("aria-label", "Search findings");
  const severity = select("Severity", [["", "All severities"], ...severities.map(s => [s, label(s)])], initial || "", update);
  const type = select("Category", [["", "All categories"], ...categories.map(c => [c, c])], "", update);
  function update() {
    const filtered = run.findings.filter(f => (!severity.value || severity.value === f.severity) &&
      (!type.value || category(f) === type.value) && [title(f), f.page, f.selector, f.scenario, f.rule, f.kind]
        .join(" ").toLowerCase().includes(search.value.toLowerCase().trim()));
    count.textContent = `${filtered.length} of ${run.findings.length}`;
    results.replaceChildren(...filtered.map(f => findingButton(run, f, inspect)));
    if (!filtered.length) results.append(empty("No matching findings", "Try a different category or severity."));
  }
  search.oninput = update;
  count.setAttribute("role", "status");
  update();
  return { element: panel(box("filters", search, type, severity, count), results), refresh(next) {
    if (JSON.stringify(next.findings) === JSON.stringify(run.findings)) return;
    run = next;
    for (const name of new Set(run.findings.map(category))) {
      if (!categories.includes(name)) {
        categories.push(name);
        type.add(new Option(name, name));
      }
    }
    update();
  } };
}

export function inspectFinding(run, f) {
  const details = box("details");
  const list = f.evidence.map((e, i) => [String(i), `Cycle ${e.cycle} · ${label(e.viewport)} · ${e.id}`]);
  const control = select("Observation", list, String(list.length - 1), load);
  const related = run.findings.filter(other => other.page === f.page && other.key !== f.key);
  function load(index) {
    loadEvidence(index).catch(() => {
      if (control.value === index) details.replaceChildren(note("Evidence is unavailable or no longer matches the inspection."));
    });
  }
  async function loadEvidence(index) {
    const route = evidenceURL(run, f, index);
    details.replaceChildren(note("Loading evidence…"));
    const item = await api(route);
    if (control.value !== index) return;
    details.replaceChildren(h("p", "", item.detail), row("Viewport", `${item.viewport.width} × ${item.viewport.height} px`),
      picture(`${route}/image`, `Captured ${item.viewport.name} page for ${title(f)}`), h("h3", "", "Reproduction"),
      h("ol", "steps", item.steps.map(step => h("li", "", step))), row("Evidence", code(f.evidence[index].screenshot)));
    if (item.trace) details.append(row("Trace", code(f.evidence[index].trace)));
  }
  open(title(f), cluster(badge(f.severity), code(`${f.page} ${f.selector || ""}`), control), details,
    related.length > 0 && h("h3", "", "On the same page"), related.map(other => button(title(other), () => inspectFinding(run, other), "link")));
  load(control.value);
}

export function historyView(runs, choose) {
  return panel(heading("Saved runs", span("muted", runs.length)), runs.map(r => {
    const btn = button([box("issue-copy", code(r.id), span("muted", r.startedAt ? date(r.startedAt) : "Unreadable checkpoint")),
      !r.unreadable && span("muted", `${r.completedCycles} cycles · ${r.uniqueFindings} findings`),
      badge(r.status), icon("next")], () => choose(r.id), "issue history");
    btn.disabled = !!r.unreadable;
    return btn;
  }));
}

const staleReasons = {
  checkout: "This candidate was verified on a different branch or commit. Review it as history; obtain a newly verified candidate for this checkout.",
  patch: "The saved patch is missing or its SHA-256 no longer matches the verification. Application is blocked.",
  approval: "An approval exists without a matching application receipt. Inspect the working tree and receipts before taking any action.",
  preflight: "The current worktree, target file, or saved evidence no longer passes preflight. Check the original checkout and evidence before obtaining a newly verified patch.",
};

function outcomeComparison(r) {
  const booking = r.target === "duplicate";
  const measure = n => new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(n);
  const side = (name, data, tested) => box("outcome-card", h("h3", "", name),
    booking && data?.bookings ? data.bookings.map(b => box("outcome-case", h("strong", "", `${label(b.profile)} client`),
      h("p", "", `${b.records} database ${b.records === 1 ? "record" : "records"} for one submission`),
      note(`${b.attempts} POST attempts · retry returned HTTP ${b.status} · ${b.sameKey ? "same request key" : "different request key"}`))) :
      data?.layout ? [row("Viewport", `${data.layout.viewport} × ${data.layout.height} CSS px`),
        row("Element bounds", `${measure(data.layout.left)}–${measure(data.layout.right)} CSS px from the left edge`),
        tested && row("Document width", `${data.layout.pageWidth} CSS px`),
        tested && typeof data.layout.visible === "boolean" && row("Element visible", data.layout.visible ? "Yes" : "No"),
        tested && typeof data.layout.clipped === "boolean" && row("Element clips content", data.layout.clipped ? "Yes" : "No")] :
      note(tested ? "Candidate measurements unavailable." : "Original measurements unavailable."));
  if (r.target === "beacon") return panel(heading("Recorded gameplay comparison"),
    note("Independent replay of the recorded inputs. This does not indicate the patch was applied."),
    box("pair", ...["before", "after"].map(side => {
      const result = r.comparison?.[side]?.game;
      return box("outcome-card", h("h3", "", side === "before" ? "Original run" : "Candidate replay"),
        result ? [note(result.observed), row("Inputs", result.inputs.map(label).join(" → "))] : note("Evidence unavailable."));
    })));
  return panel(heading("Recorded outcome comparison", r.verification && badge(r.verification.passed ? "passed" : "failed",
    r.verification.passed ? "Historical pass" : "Historical failure")),
    note(booking ? "Lost-response test: the first POST commits and its response is dropped before the client retries. Counts are for that intent in each test database." :
      "Measured horizontal bounds of #distance on /walks. The original finding records rounded coordinates."),
    box("pair", side("Original inspection", r.comparison?.before, false), side("Candidate verification", r.comparison?.after, true)),
    note("Candidate measurements come from the verification run, not the current checkout."));
}

export function repairView(repairs, decide, previous) {
  if (!repairs.length) return empty("No repair jobs yet", "Supported findings can produce a proposed patch during a live run.");
  const body = box("details");
  const selectRepair = select("Repair job", repairs.map(r => [r.id, `${label(r.status)} · ${r.id}`]),
    repairs.find(r => r.id === previous)?.id || repairs.find(r => r.status === "pending")?.id || repairs[0].id, load);
  function load(id) {
    loadRepair(id).catch(() => {
      if (selectRepair.value === id) body.replaceChildren(note("Unable to read this repair safely. Check the saved evidence."));
    });
  }
  async function loadRepair(id) {
    body.replaceChildren(note("Checking receipts and patch…"));
    const r = await api(`repairs/${id}`);
    if (selectRepair.value !== id) return;
    const v = r.verification;
    const facts = panel(heading("Recorded verification", v && badge(v.passed ? "passed" : "failed")),
      v ? row(r.target === "duplicate" ? "Booking fault cases (both clients)" : r.target === "beacon" ? "Browser replay captures" : "Page visits across viewports", v.pages) :
        note("No verification result recorded."),
      v?.finishedAt && row("Finished", date(v.finishedAt)),
      v?.run && row("Inspection", code(`artifacts/${r.id}/${v.run}/inspection.json`)));
    const receipts = panel(heading("Execution receipts"), row("Omega plan", r.planTrace), row("Omega delegation", r.delegationTrace),
      row("Tirion worker", r.worker), row("Session", r.session), row("Outcome", r.outcome));
    const action = r.status === "pending" ? cluster(button("Reject patch", () => decide(r, "reject")),
      button("Review & apply", () => decide(r, "apply"), "primary", "check")) : null;
    const statusText = { stale: staleReasons[r.staleReason] || "This patch is no longer eligible to apply.",
      pending: "Eligible for explicit approval. No application is recorded.",
      rejected: "Rejected by a developer. The original evidence and patch are retained.",
      failed: `Repair failed during ${r.phase || "verification"}. No approval is available.`,
      incomplete: "No final candidate has been recorded.",
      applied: `Application as an unstaged edit was recorded${r.appliedAt ? ` on ${date(r.appliedAt)}` : ""}.` };
    body.replaceChildren(panel(heading(title({ kind: r.finding }), badge(r.status)), h("p", "", r.impact),
      h("p", "", h("strong", "", "Patch applicability: "), statusText[r.status]),
      row("Target", code(r.file)), row("Base revision", code(r.base)), row("Patch SHA-256", code(r.digest || "No patch"))),
      outcomeComparison(r),
      r.diagnosis && panel(h("h2", "", "Omega diagnosis"), note(r.diagnosis)),
      r.diff ? panel(heading("Proposed changes", code(r.file)), h("pre", "diff", r.diff.split("\n").map(line =>
        span(line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : "", line + "\n")))) : note(r.patchChanged ? "Patch contents do not match the recorded SHA-256." : "No patch recorded."),
      box("pair", facts, receipts), box("pair", panel(heading("Original inspection screenshot"), picture(`repairs/${id}/before`, "Original inspection")),
        panel(heading("Candidate verification screenshot"), v?.run ? picture(`repairs/${id}/after`, "Candidate in the verification run") : note("Not captured."))));
    if (action) body.append(action);
  }
  load(selectRepair.value);
  return box("stack", selectRepair, body);
}
