import { api, badge, box, cluster, code, disclosure, h, heading, label, note, panel, picture, row, select, timestamp } from "./ui.js";

const outcomes = { budget: "Budget reached", objective: "Objective completed", failed: "Autonomous play failed", timeout: "Autonomous play timed out",
  running: "Partial record (active or interrupted)", "local-only": "Deterministic replay only" };

export function gameView(run, repairs, onRepair) {
  const body = box("stack", note("Loading recorded game evidence…"));
  async function init() {
    const { demo, episodes } = await api("game");
    const playable = h("a", "game-link", "Open playable Beacon Run ↗");
    playable.href = demo;
    playable.target = "_blank";
    playable.rel = "noopener noreferrer";
    const cycle = run?.games ?? [];
    const attached = cycle.map(s => s.artifact).reverse().find(id => episodes.some(e => e.id === id));
    const initial = attached || episodes.find(e => e.mode === "omega" && ["objective", "budget"].includes(e.outcome))?.id || episodes[0]?.id;
    const detail = box("stack");
    const control = select("Game episode", episodes.map(e => [e.id, `${e.id} · ${outcomes[e.outcome] || label(e.outcome)}`]), initial, load);
    body.replaceChildren(panel(heading("Beacon Run", playable), note("Collect three energy cells, then reach the exit to light the relay."),
      cycle.length ? disclosure("Selected run’s game stages", cycle.map(s => row(`Cycle ${s.cycle}`, `${label(s.status)} · ${outcomes[s.outcome] || "No completed episode yet"}`))) : null,
      episodes.length ? control : note("No gameplay evidence yet. Select Game Playtester when starting a run.")), detail);
    function load(id) {
      renderEpisode(id).catch(() => {
        if (control.value === id) detail.replaceChildren(note("Game evidence is unavailable."));
      });
    }
    async function renderEpisode(id) {
      detail.replaceChildren(note("Loading episode…"));
      const game = await api(`game/${id}`);
      if (control.value !== id) return;
      const status = outcomes[game.outcome] || label(game.outcome);
      const steps = panel(heading("Recorded AI actions"), game.actions.length ? h("ol", "steps game-history", game.actions.map(s => h("li", "",
        h("strong", "", label(s.action)), ` · ${s.state.cells}/3 cells · ${s.state.score} points · ${timestamp(s.time)}`,
        s.receipt ? box("muted", "Omega trace ", code(s.receipt.traceId), " · call ", code(s.receipt.callId)) : note("No completed Omega receipt for this input.")))) :
        note("No AI-selected actions were recorded. Deterministic replays are not autonomous gameplay."));
      const preview = panel(heading("Recorded progress"), row("Outcome", status), row("Observation", "Player-visible DOM, sent as text"),
        row("Model requests", `${game.requests} / ${game.limits.maxRequests}`), game.state && row("Progress", `${game.state.cells}/3 cells · ${game.state.score} points · ${game.state.phase}`),
        game.failure && note(game.failure), game.preview && picture(`game/${id}/preview`, "Recorded Beacon Run board and controls"));
      const findings = panel(heading("Verified gameplay findings"), game.findings.length ? game.findings.map(f => box("report-item",
        heading(`${f.id} · ${label(f.kind.replace(/^game-/, ""))}`, badge(f.severity)), note(`Expected: ${f.expected}. Observed: ${f.observed}.`),
        note(`Reproduced in an independent replay · ${f.origin === "autonomous" ? "first observed during autonomous play" : "first observed in a local check"}`),
        disclosure("Reproduction sequence and screenshot", h("p", "", f.inputs.map(label).join(" → ")), picture(`game/${id}/${f.id}`, `Replay evidence for ${f.id}`)))) :
        note("No independently reproduced issues in this episode."), game.suspected.length ? disclosure("AI-episode observations",
          game.suspected.map(s => row(`Input ${s.step}`, label(s.kind)))) : null);
      const candidates = repairs.filter(r => r.target === "beacon" && !r.unreadable);
      detail.replaceChildren(box("pair", preview, steps), findings, panel(heading("Related Beacon Run repairs"),
        candidates.length ? candidates.map(r => row(r.sourceRun === id ? "From this episode" : "From another episode",
          cluster(h("button", "link", r.id), badge(r.status)))) : note("No game repair candidates recorded.")));
      [...detail.querySelectorAll("button.link")].forEach((button, i) => { button.type = "button"; button.onclick = () => onRepair(candidates[i].id); });
    }
    if (initial) load(initial);
  }
  init().catch(() => body.replaceChildren(note("Game Playtester is unavailable. Refresh to try again.")));
  return body;
}
