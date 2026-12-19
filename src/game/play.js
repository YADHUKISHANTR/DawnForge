import { beacon } from "./rules.js";

const game = beacon(new URLSearchParams(location.search).get("profile") === "defective");
const board = document.querySelector("#board");
const glyph = { wall: "▦", cell: "◆", exit: "◎", player: "◉", start: "·", floor: "" };
const keys = new Map([["ArrowUp", "up"], ["ArrowDown", "down"], ["ArrowLeft", "left"], ["ArrowRight", "right"], ["p", "pause"], ["r", "restart"]]);

function render() {
  const { x, y, phase, score, cells } = game.state;
  const descriptions = [];
  const tiles = game.tiles.flatMap((row, j) => [...row].map((tile, i) => {
    const kind = tile === "#" ? "wall" : tile === "E" ? "exit" : tile === "S" ? "start" :
      tile === "C" && !cells.has(`${i},${j}`) ? "cell" : "floor";
    const player = x === i && y === j;
    if (kind !== "floor" || player) descriptions.push(`${i + 1},${j + 1}: ${kind}${player ? " with player" : ""}`);
    const el = document.createElement("span");
    el.className = `tile ${kind}${player ? " player" : ""}`;
    el.textContent = glyph[player ? "player" : kind];
    el.setAttribute("aria-hidden", "true");
    return el;
  }));
  board.replaceChildren(...tiles);
  board.setAttribute("aria-label", `Relay map, 7 columns by 5 rows. ${descriptions.join("; ")}`);
  document.querySelector("#score").textContent = score;
  document.querySelector("#cells").textContent = `${cells.size} / 3`;
  document.querySelector("#phase").textContent = phase;
  const pause = document.querySelector('[data-action="pause"]');
  pause.textContent = phase === "Paused" ? "Resume" : "Pause";
  pause.disabled = phase === "Complete";
  const message = phase === "Complete" ? "Relay online. Mission complete!" : phase === "Paused" ? "Paused. Resume to continue." :
    cells.size === 3 ? "Exit unlocked. Bring the cells to the relay." : "Relay offline. Collect all three cells.";
  const status = document.querySelector("#message");
  if (status.textContent !== message) status.textContent = message;
}

function act(action) { game.act(action); render(); }
for (const button of document.querySelectorAll("[data-action]")) button.onclick = () => act(button.dataset.action);
window.addEventListener("keydown", event => {
  const action = keys.get(event.key);
  if (!action || event.ctrlKey || event.altKey || event.metaKey) return;
  event.preventDefault();
  if (!event.repeat) act(action);
});
render();
