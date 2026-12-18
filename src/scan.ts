import { inspectSite } from "./engine.ts";

const target = process.argv[2];
if (!target) throw new Error("Pass an authorized loopback URL after npm run scan --");
const { directory, report } = await inspectSite(target);
console.log(`${report.pages.length} page captures, ${report.findings.length} findings: ${directory}`);
if (report.truncated) console.warn("Page limit reached; coverage is partial.");
if (report.pages.some(page => page.url === report.startUrl && (!page.status || page.status >= 400))) {
  console.error("Could not load the starting page at every width.");
  process.exitCode = 1;
}
