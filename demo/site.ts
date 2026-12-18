import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { bookingPage, bookingStore } from "./bookings.ts";

const pages = new Map([
  ["/", {
    title: "The walking club",
    body: `<section class="intro">
      <div><p class="kicker">Field guide &nbsp; / &nbsp; No. 01</p>
        <h1>Out before<br>the crowds.</h1>
        <p>Small-group walks for early risers. Find a trail, pack light and catch the first light together.</p>
        <a class="button" id="explore" href="/walks">Find a walk <span aria-hidden="true">↗</span></a>
      </div>
      <figure><img src="/ridge.svg" alt="Sunrise above the pine forests of Copper Ridge">
        <figcaption>Copper Ridge &nbsp; · &nbsp; 06:10 AM</figcaption></figure>
    </section>`,
  }],
  ["/walks", {
    title: "Copper Ridge",
    // Intentional defects: missing alt, constrained text, wide route strip, dead link and exception.
    body: `<section class="intro">
      <div><p class="kicker">Saturday &nbsp; / &nbsp; 06:10 AM</p>
        <h1>Copper Ridge</h1>
        <p id="meeting">Meet at the forest gate beside the old ranger station. Bring a headlamp.</p>
        <p id="distance">8.4 km &nbsp; · &nbsp; Moderate &nbsp; · &nbsp; 3 hours</p>
        <a class="button" href="/pack">Packing list <span aria-hidden="true">↗</span></a>
        <a id="map" href="/trail-map">Trail map</a>
      </div>
      <figure><img id="ridge" src="/ridge.svg"><figcaption>Route 01 &nbsp; · &nbsp; North face</figcaption></figure>
    </section>
    <script>function loadForecast() { throw new Error('Trail forecast unavailable'); } loadForecast();</script>`,
  }],
  ["/pack", {
    title: "Packing list",
    body: `<section><p class="kicker">Trail essentials</p><h1>Packing list</h1>
      <form><fieldset><legend>Check your kit</legend>
        ${["Headlamp", "Water bottle", "Rain shell", "Trail snacks"].map(item =>
          `<label><input type="checkbox"> ${item}</label>`).join("")}
      </fieldset><output aria-live="polite">0 of 4 packed</output></form>
      <script>
        const kit = document.querySelector('form');
        kit.addEventListener('change', () => {
          kit.querySelector('output').textContent = kit.querySelectorAll(':checked').length + ' of 4 packed';
        });
      </script></section>`,
  }],
]);

function render(path: string, bookings: boolean) {
  const page = bookings && path === "/book" ? bookingPage : pages.get(path) ?? {
    title: "Page not found",
    body: `<section><p class="kicker">404</p><h1>Off the trail.</h1><a href="/">Back home</a></section>`,
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${page.title} | Daybreak Walking Club</title><link rel="icon" href="data:,">
    <link rel="stylesheet" href="/style.css"></head><body>
    <header><a class="brand" href="/"><span aria-hidden="true">◒</span> Daybreak</a>
      <nav aria-label="Main"><a href="/">Home</a><a href="/walks">Walks</a></nav></header>
    <main>${page.body}${bookings && path === "/pack" ? '<a class="button" href="/book">Reserve a walk</a>' : ""}</main>
    <footer>Daybreak Walking Club <span>Est. 2018</span></footer></body></html>`;
}

export async function startDemo(port = 0, bookingPath?: string) {
  const css = await readFile(new URL("./style.css", import.meta.url));
  const art = await readFile(new URL("./ridge.svg", import.meta.url));
  const script = bookingPath ? await readFile(new URL("./booking.js", import.meta.url)) : undefined;
  const store = bookingPath ? bookingStore(bookingPath) : undefined;
  const server = createServer((req, res) => {
    const path = req.url?.split("?")[0] ?? "/";
    if (store && path === "/api/bookings") {
      return store.submit(req, res).catch(() => res.writeHead(500).end());
    }
    if (script && path === "/booking.js") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(script);
    if (path === "/style.css") return res.writeHead(200, { "Content-Type": "text/css" }).end(css);
    if (path === "/ridge.svg") return res.writeHead(200, { "Content-Type": "image/svg+xml" }).end(art);
    const found = pages.has(path) || (store && path === "/book");
    res.writeHead(found ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" }).end(render(path, !!store));
  });
  server.on("close", () => store?.close());
  server.listen(port, "127.0.0.1");
  await once(server, "listening").catch(error => { store?.close(); throw error; });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local demo address");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    records: () => {
      if (!store) throw new Error("Booking storage is disabled");
      return store.records();
    },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
