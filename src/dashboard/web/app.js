import { api, box, h, code, span, badge, cluster, note, label, button, select, row, empty, modal, open, timestamp, date, duration } from "./ui.js";
import { overview, explorer, inspectFinding, repairView, historyView } from "./views.js";
import { gameView } from "./game.js";
import { report, download } from "./report.js";
import { sonarView } from "./sonar.js";

const main = document.querySelector("main");
const picker = document.querySelector("#runs");
const notice = document.querySelector("#notice");
const warning = document.querySelector("#warning");
const updated = document.querySelector("#updated");
const nav = document.querySelector("nav");
const pages = { overview: "Overview", findings: "Findings", repairs: "Repairs", game: "Game Playtester", sonar: "SonarQube", history: "Run History", report: "Morning Report" };
let view = "overview";
let run, selected, generation = 0;
let runs = [], repairs = [];
let busy = false;
let refreshing = false;
let updateFindings;
let repairSelection;

for (const [key, name] of Object.entries(pages)) {
  const item = button(name, () => navigate(key), "nav-item", key);
  item.dataset.page = key;
  nav.append(item);
}
function navigate(key, severity) {
  view = key;
  render(severity);
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
function choose(id) {
  selected = id;
  view = "overview";
  refreshView();
}
function refreshView() {
  refresh(true).catch(showError);
}
picker.onchange = () => choose(picker.value);
document.querySelector("#refresh").onclick = refreshView;

function render(severity) {
  document.title = `DawnForge · ${pages[view]}`;
  for (const item of nav.children) {
    if (item.dataset.page === view) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  const actions = cluster();
  const subtitle = { overview: "Your software improves while you sleep.", findings: "Recorded defects, grouped across inspections.",
    repairs: "All local repair jobs · no changes without approval.", history: "Persisted overnight and development runs.",
    game: "Autonomous and deterministic Beacon Run evidence.", sonar: "Cloud findings, scoped repairs and candidate verification.", report: run && `Run snapshot · ${date(run.updatedAt)}` };
  const name = view === "overview" ? "Command center" : pages[view];
  const header = box("page-title split", box("", h("h1", "", name), note(subtitle[view])), actions);
  if (view === "overview" || view === "history") {
    const start = button("New run", () => configure(false), "primary", "play");
    start.disabled = busy || runs.some(r => r.status === "running");
    if (run && ["interrupted", "pending", "failed"].includes(run.status)) {
      const resume = button("Resume run", () => configure(true), "", "history");
      resume.disabled = start.disabled;
      actions.append(resume);
    }
    actions.append(start);
  }
  if (run && view === "report") actions.append(button("Download HTML", () => download(run, repairs).catch(showError), "primary", "download"));
  const job = repairSelection ?? main.querySelector('select[aria-label="Repair job"]')?.value;
  repairSelection = undefined;
  main.replaceChildren(header);
  if (view === "repairs") return main.append(repairView(repairs, decision, job));
  if (view === "history" && runs.length) return main.append(historyView(runs, choose));
  if (view === "game") return main.append(gameView(run, repairs, id => { repairSelection = id; navigate("repairs"); }));
  if (view === "sonar") return main.append(sonarView());
  if (!run) return main.append(empty("No readable runs yet", "Start a new run from Overview or select a saved run."));
  const inspect = f => inspectFinding(run, f);
  if (view === "overview") main.append(...overview(run, repairs, navigate, inspect));
  if (view === "findings") {
    const list = explorer(run, inspect, severity);
    updateFindings = list.refresh;
    main.append(list.element);
  }
  if (view === "report") main.append(report(run, repairs));
}
function showError(error) {
  warning.hidden = false;
  warning.textContent = error?.message || "Dashboard unavailable. Try refreshing.";
}
async function refresh(force = false) {
  const request = ++generation;
  refreshing = true;
  try {
    const history = await api("runs");
    const id = history.find(r => r.id === selected && !r.unreadable)?.id || history.find(r => !r.unreadable)?.id;
    const current = id && await api(`runs/${id}`);
    const jobs = await api("repairs");
    if (request !== generation) return;
    const switched = run?.id !== current?.id;
    const jobsChanged = JSON.stringify(jobs) !== JSON.stringify(repairs);
    const changed = switched || run?.updatedAt !== current?.updatedAt || run?.status !== current?.status ||
      jobsChanged || JSON.stringify(history) !== JSON.stringify(runs);
    const reconnect = !warning.hidden;
    const previous = run?.status;
    run = current;
    runs = history;
    repairs = jobs;
    selected = id;
    warning.hidden = true;
    if (changed || force || reconnect) {
      picker.replaceChildren(...runs.filter(r => !r.unreadable).map(r => new Option(r.id, r.id, false, r.id === id)));
      if (!id) picker.add(new Option("No saved run", ""));
      picker.disabled = !id;
      document.querySelector("#state").replaceChildren(...(run ? [badge(run.status)] : []));
      if (force || switched || reconnect || view !== "findings" && (view !== "repairs" || jobsChanged)) render();
      else if (view === "findings" && run) updateFindings(run);
      if (previous !== run?.status || force) notice.textContent = run ? `${run.id}: ${label(run.status)}, ${run.completedCycles} cycles` : "No saved runs";
    }
    updated.textContent = `Updated ${timestamp(Date.now())}`;
  } catch (error) {
    if (request !== generation) return;
    selected = run?.id;
    if (run) picker.value = run.id;
    showError(error);
    if (!run) main.replaceChildren(empty("Unable to load the dashboard", "Check the server and reopen its private link."));
  } finally {
    if (request === generation) refreshing = false;
  }
}

function confirmForm(title, content, action, data, text) {
  const input = h("input");
  input.type = "checkbox";
  input.required = true;
  const confirm = h("label", "confirm", input, text);
  const error = h("p", "error");
  error.setAttribute("role", "alert");
  const submit = h("button", "primary", title);
  submit.type = "submit";
  submit.disabled = true;
  input.onchange = () => { submit.disabled = !input.checked; };
  const form = h("form", "stack", content, confirm, error, cluster(button("Cancel", () => modal.close()), submit));
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !input.checked) return;
    busy = submit.disabled = true;
    error.textContent = "";
    try {
      const result = await api(action, { ...data(), confirmed: true });
      modal.close();
      if (action === "start" || action === "resume") { selected = result.id; view = "overview"; }
      busy = false;
      await refresh(true);
      notice.textContent = `${title} accepted for ${result.id}`;
    } catch (e) { error.textContent = e.message; }
    finally { busy = false; submit.disabled = !input.checked; }
  };
  open(title, form);
  return input;
}

function configure(resume) {
  const quota = "Live runs use Omega and may delegate code edits to Tirion. This consumes model quota and sends scoped demo evidence and sources to your configured models.";
  if (resume) {
    const saved = run;
    return confirmForm("Resume run", [code(saved.id), row("Operating time", duration(saved.elapsedMs)),
      row("Configured duration", duration(saved.durationMs)), row("Interval", duration(saved.intervalMs)),
      note(saved.maxModelRequests ? quota : "Local inspections only. No model calls.")], "resume", () => ({ id: saved.id }), "Resume with these saved limits.");
  }
  const durationField = h("input");
  const interval = h("input");
  const warning = note("");
  for (const control of [durationField, interval]) {
    control.required = true;
    control.pattern = "[0-9]+[smh]";
    control.title = "Whole number followed by s, m or h";
  }
  const preset = select("Mode", [["development", "Short development · live"], ["overnight", "Overnight · live"],
    ["local", "Local scans · no models"]], "development", reset);
  const engine = select("Engines", [["ui,resilience", "UI & network"], ["ui", "UI / accessibility"], ["resilience", "Network resilience"],
    ["game", "Game Playtester"], ["all", "All three engines"]], "ui,resilience", () => { confirmation.checked = false; confirmation.onchange(); });
  const confirmation = confirmForm("Start run", [box("pair", h("label", "field", "Mode", preset), h("label", "field", "Engines", engine)), box("pair",
    h("label", "field", "Duration", durationField), h("label", "field", "Inspection interval", interval)),
    note("Use 30s, 2m or 6h. Duration: 1s–24h. Interval: 30s–24h. The last cycle finishes in full."), warning],
    "start", () => ({ mode: preset.value, engines: engine.value, duration: durationField.value, interval: interval.value }), "I confirm these run settings and any model use.");
  function reset(mode) {
    durationField.value = mode === "overnight" ? "6h" : "2m";
    interval.value = mode === "overnight" ? "30m" : "1m";
    warning.textContent = mode === "local" ? "Only local Chromium inspections. No models or repairs." :
      `${quota} ${mode === "overnight" ? "Up to 2 repairs and 128 requests." : "Up to 1 repair and 28 requests."}`;
    confirmation.checked = false;
    confirmation.onchange();
  }
  durationField.oninput = interval.oninput = () => {
    confirmation.checked = false;
    confirmation.onchange();
  };
  reset(preset.value);
}
function decision(r, action) {
  const apply = action === "apply";
  confirmForm(apply ? "Apply patch" : "Reject patch", [row("File", code(r.file)), row("Base", code(r.base)), row("SHA-256", code(r.digest)),
    note(apply ? "This modifies the original project as an unstaged edit. Nothing will be committed or pushed." : "Rejection is permanent. Evidence stays in repair history.")],
    action, () => ({ id: r.id, digest: r.digest, token: r.token }), apply ? "I reviewed this exact diff and approve applying it." : "I reviewed this patch and reject it.");
}

await refresh(true);
async function poll() {
  try {
    if (!document.hidden && !busy && !modal.open && !refreshing) await refresh();
  } finally {
    setTimeout(schedulePoll, runs.some(r => r.status === "running") ? 4000 : 20000);
  }
}
function schedulePoll() {
  poll().catch(showError);
}
setTimeout(schedulePoll, 4000);
