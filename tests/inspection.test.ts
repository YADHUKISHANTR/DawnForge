import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startDemo } from "../demo/site.ts";
import { inspectSite, viewports } from "../src/engine.ts";
import { inScope, localTarget } from "../src/network.ts";

async function scratch(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "dawnforge-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function serve(t: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server[Symbol.asyncDispose]());
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

test("only HTTP(S) loopback targets and exact-origin, credential-free links are accepted", () => {
  const base = localTarget("http://localhost:4173/walks#top");
  assert.equal(base.hash, "");
  assert.equal(inScope("/pack", base)?.pathname, "/pack");
  assert.equal(localTarget("http://[::1]/").hostname, "[::1]");
  for (const value of ["file:///", "javascript:void(0)", "http://localhost.invalid/", "http://user@localhost:4173/"]) {
    assert.throws(() => localTarget(value));
    assert.equal(inScope(value, base), undefined);
  }
  for (const value of ["//localhost:4174/", "https://localhost:4173/", "//127.0.0.1:4173/"]) {
    assert.equal(inScope(value, base), undefined);
  }
});

test("real Chromium discovers the demo, checks all viewports and persists matching evidence", async t => {
  const demo = await startDemo();
  t.after(demo.close);
  const { report, directory } = await inspectSite(demo.url, await scratch(t));
  assert.deepEqual(JSON.parse(await readFile(join(directory, "inspection.json"), "utf8")), report);
  assert.equal(report.truncated, false);
  assert.equal(report.pages.length, 12);
  for (const size of viewports) {
    const visits = report.pages.filter(page => page.viewport.name === size.name);
    assert.deepEqual(visits.map(v => new URL(v.url).pathname).sort(), ["/", "/pack", "/trail-map", "/walks"]);
    assert.equal(visits.find(v => v.url.endsWith("/trail-map"))?.status, 404);
    for (const record of visits) {
      const image = await readFile(join(directory, record.screenshot));
      assert.equal(image.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert(image.readUInt32BE(16) >= size.width && image.readUInt32BE(20) >= size.height);
    }
    const issues = report.findings.filter(f => f.viewport.name === size.name);
    assert(issues.some(f => f.kind === "accessibility" && f.rule === "image-alt" && f.selector === "#ridge"));
    assert(issues.some(f => f.kind === "clipped-text" && f.selector === "#meeting"));
    assert(issues.some(f => f.kind === "broken-navigation" && f.selector === "#map" && f.detail.includes("404")));
    assert(issues.some(f => f.kind === "runtime" && f.detail.includes("Trail forecast unavailable")));
    assert.equal(issues.some(f => f.kind === "overflow" && f.selector === "#distance"), size.name === "mobile");
    for (const finding of issues) {
      assert.equal(new URL(finding.url).pathname, "/walks", `unexpected finding: ${finding.detail}`);
      assert(Number.isFinite(Date.parse(finding.timestamp)) && finding.severity && finding.steps.length >= 3);
      assert(visits.some(v => v.screenshot === finding.screenshot && v.url === finding.url));
    }
  }
});

test("blocks other ports including redirects and subresources; resolves fragments and a mobile-only link", async t => {
  let otherHits = 0;
  const other = await serve(t, (_, res) => { otherHits++; res.end(); });
  const origin = await serve(t, (req, res) => {
    if (req.url === "/go") return res.writeHead(302, { Location: "/out" }).end();
    if (req.url === "/out") return res.writeHead(302, { Location: other }).end();
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><html lang="en"><title>Scope</title><main><h1 id="title">Scope</h1>
      <a href="${other}">Outside</a><img src="${other}/image" alt="">
      <a href="/go">Redirect</a><a href="#title">Title</a><a href="#missing">Missing</a>
      <a href="/mobile" hidden>Mobile</a><script>
        if (innerWidth < 500) document.querySelector('[hidden]').hidden = false;
      </script></main></html>`);
  });
  const requests: string[] = [];
  const { report } = await inspectSite(origin, await scratch(t), {
    name: "observed", beforeRequest: async req => { requests.push(req.url()); },
  });
  assert.equal(otherHits, 0);
  assert.equal(report.scenario, "observed");
  assert(requests.includes(`${origin}/out`));
  assert(requests.every(url => new URL(url).origin === origin));
  assert.equal(report.pages.filter(p => p.blocked).length, 3);
  assert.equal(report.pages.filter(p => p.url === `${origin}/mobile`).length, 3);
  const broken = report.findings.filter(f => f.kind === "broken-navigation");
  assert.equal(broken.length, 6);
  assert(broken.every(f => f.target?.endsWith("#missing")));
});
