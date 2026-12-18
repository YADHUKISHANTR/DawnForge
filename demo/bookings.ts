import type { IncomingMessage, ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";

export interface Booking {
  id: number;
  intent: string;
  requestKey: string;
  name: string;
  seats: number;
  createdAt: string;
}

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function bookingStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY, intent TEXT NOT NULL, requestKey TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL, seats INTEGER NOT NULL, createdAt TEXT NOT NULL
  ) STRICT`);
  const insert = db.prepare(`INSERT INTO bookings (intent, requestKey, name, seats, createdAt)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(requestKey) DO NOTHING`);
  const lookup = db.prepare("SELECT * FROM bookings WHERE requestKey = ?");
  const all = db.prepare("SELECT * FROM bookings ORDER BY id");

  async function submit(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, data: object) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };
    const host = `127.0.0.1:${req.socket.localPort}`;
    if (req.method !== "POST" || req.headers.host !== host || req.headers.origin !== `http://${host}` ||
        req.headers["content-type"] !== "application/json") return send(403, { error: "Local demo only" });
    const length = Number(req.headers["content-length"]);
    if (!Number.isSafeInteger(length) || length < 1 || length > 2048) return send(413, { error: "Invalid size" });
    let data;
    try {
      let body = "";
      for await (const chunk of req.setEncoding("utf8")) body += chunk;
      data = JSON.parse(body);
    } catch {
      return send(400, { error: "Invalid JSON" });
    }
    const { name, seats, intent, requestKey } = data ?? {};
    if (typeof name !== "string" || !name.trim() || name.length > 60 || !Number.isInteger(seats) ||
        seats < 1 || seats > 6 || typeof intent !== "string" || !uuid.test(intent) ||
        typeof requestKey !== "string" || !uuid.test(requestKey)) return send(400, { error: "Invalid booking" });

    // Each commit is durable before the HTTP response. A retry must reuse its request key.
    const result = insert.run(intent, requestKey, name, seats, new Date().toISOString());
    const row = lookup.get(requestKey)!;
    if (row.intent !== intent || row.name !== name || row.seats !== seats) return send(409, { error: "Key conflict" });
    send(result.changes ? 201 : 200, { id: row.id, name: row.name, seats: row.seats });
  }
  return {
    submit,
    records: () => all.all() as unknown as Booking[],
    close: () => db.close(),
  };
}

export const bookingPage = {
  title: "Reserve a walk",
  body: `<section class="intro"><div><p class="kicker">Copper Ridge &nbsp; / &nbsp; Saturday, 06:10 AM</p>
    <h1>Reserve a walk</h1><p>Local practice booking only. Use a test name. No payment or real reservation.</p>
    <form id="booking" aria-busy="false">
      <label>Test name <input id="guest" type="text" required maxlength="60" autocomplete="off"></label>
      <label>Places <input id="places" type="number" min="1" max="6" value="1" required></label>
      <button class="button" type="submit">Reserve places</button>
    </form>
    <p role="status" id="status">Ready to book.</p><p id="confirmation"></p></div>
    <figure><img src="/ridge.svg" alt="Sunrise on Copper Ridge"><figcaption>Daybreak &nbsp; · &nbsp; Trail 01</figcaption></figure>
  </section><script src="/booking.js"></script>`,
};
