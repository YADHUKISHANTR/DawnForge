// Beacon Run rules. This is the only eligible game repair target.
export function beacon(defective) {
  const fresh = () => ({ x: 1, y: 1, score: 0, cells: new Set(), phase: "Playing" });
  let state = fresh();
  const tiles = ["#######", "#SC..E#", "#.##..#", "#C..C.#", "#######"];
  const moves = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  return { tiles, get state() { return state; }, act(action) {
    if (action === "restart") {
      const previous = state;
      state = fresh();
      if (defective) state.cells = previous.cells;
      state.score = state.cells.size * 100;
    } else if (action === "pause" && state.phase !== "Complete") {
      state.phase = state.phase === "Paused" ? "Playing" : "Paused";
    } else if (state.phase === "Playing" && Object.hasOwn(moves, action)) {
      const [dx, dy] = moves[action];
      const x = state.x + dx, y = state.y + dy;
      const tile = tiles[y]?.[x];
      if (!tile || tile === "#") return;
      state.x = x;
      state.y = y;
      const cell = `${x},${y}`;
      if (tile === "C" && (defective || !state.cells.has(cell))) {
        state.cells.add(cell);
        state.score += 100;
      }
      if (tile === "E" && state.cells.size === 3) state.phase = "Complete";
    }
  } };
}
