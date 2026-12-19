const secret = location.hash.slice(1);
if (/^[0-9a-f]{64}$/.test(secret)) {
  sessionStorage.setItem("dawnforge", secret);
  history.replaceState(null, "", "/");
}

export async function api(route, data) {
  const response = await fetch(`/api/${route}`, {
    headers: { "X-DawnForge": sessionStorage.getItem("dawnforge") || "", "Content-Type": "application/json" },
    method: data ? "POST" : "GET", body: data && JSON.stringify(data), signal: AbortSignal.timeout(30_000), redirect: "error",
  });
  if (!response.ok) throw new Error((await response.json()).error);
  return response.headers.get("content-type") === "image/png" ? response.blob() : response.json();
}

// Strings always become text nodes, including model output, patch lines and evidence.
export function h(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}
export const box = (cls, ...children) => h("div", cls, ...children);
export const span = (cls, ...children) => h("span", cls, ...children);
export const note = text => h("p", "muted", text);
export const cluster = (...children) => box("cluster", ...children);
export const split = (...children) => box("split", ...children);
export const heading = (title, ...controls) => box("panel-head split", h("h2", "", title), ...controls);
export const panel = (...children) => h("section", "panel", ...children);
export const code = value => h("code", "", value);
export const label = value => String(value).replaceAll("-", " ").replace(/^./, c => c.toUpperCase());
export const badge = (status, text = label(status)) => span(`badge ${status}`, text);
export const disclosure = (text, ...content) => h("details", "disclosure", h("summary", "", text), box("disclosure-body", ...content));
export const timestamp = value => new Date(value).toLocaleTimeString("en-GB");
export const date = value => new Date(value).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
export function duration(ms) {
  const n = Math.floor(ms / 1000);
  if (ms < 1000 && ms > 0) return `${ms} ms`;
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map(v => String(v).padStart(2, "0")).join(":");
}
export const titles = {
  "game-score": "Repeat energy cell increases score", "game-restart": "Restart retains game progress", "game-pause": "Pause does not preserve progress",
  "game-state": "Inconsistent game state", "game-runtime": "Game runtime or resource failure", "game-layout": "Game layout overflow",
  "duplicate-submission": "Duplicate booking submission", "recovery-failure": "Booking does not resume after reconnect",
  "frozen-loading": "Booking stuck in loading state", "lost-form-data": "Form data lost after server error",
  "state-mismatch": "Confirmation and saved booking differ", overflow: "Horizontal overflow on mobile",
  "clipped-text": "Clipped text", "broken-navigation": "Broken navigation", runtime: "Uncaught runtime error",
};
export const title = f => f.rule === "image-alt" ? "Missing image alternative text" : titles[f.kind] || label(f.rule || f.kind);
export const category = f => f.kind.startsWith("game-") ? "Gameplay" : f.scenario ? "Resilience" : ({ overflow: "Layout", "clipped-text": "Layout", "broken-navigation": "Navigation" }[f.kind] || label(f.kind));
export function svg(name, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}
export function icon(name) {
  const node = svg("svg", { class: "icon", "aria-hidden": "true" });
  node.append(svg("use", { href: `/icons.svg#${name}` }));
  return node;
}
export function button(text, click, cls = "", glyph) {
  const btn = h("button", cls, glyph && icon(glyph), text);
  btn.type = "button";
  btn.onclick = click;
  return btn;
}
export function select(name, items, value, change) {
  const control = h("select", "", items.map(([id, text]) => new Option(text, id)));
  control.value = value;
  control.setAttribute("aria-label", name);
  control.onchange = () => change(control.value);
  return control;
}
export function picture(route, alt, small = false) {
  const frame = box(small ? "thumbnail" : "capture", small ? "" : "Loading capture…");
  api(route).then(blob => {
    const img = h("img");
    img.alt = alt;
    img.src = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(img.src);
      if (!small) {
        frame.tabIndex = 0;
        frame.setAttribute("role", "region");
        frame.setAttribute("aria-label", `Screenshot viewer: ${alt}`);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(img.src);
      frame.replaceChildren(small ? icon("findings") : "Screenshot unavailable");
    };
    frame.replaceChildren(img);
  }).catch(() => frame.replaceChildren(small ? icon("findings") : "Screenshot unavailable"));
  return frame;
}
export const empty = (text, detail) => box("empty", h("h2", "", text), detail && note(detail));
export const modal = document.querySelector("dialog");
export function open(title, ...content) {
  const close = button("", () => modal.close(), "icon-button", "close");
  close.setAttribute("aria-label", "Close dialog");
  const name = h("h2", "", title);
  name.id = "dialog-title";
  modal.replaceChildren(split(name, close), ...content);
  modal.showModal();
  modal.scrollTop = 0;
}
export function row(name, value) {
  return box("property", span("muted", name), span("value", value ?? "Not recorded"));
}
export const evidenceURL = (run, f, index) => `evidence/${run.id}/${f.key}/${index}`;
