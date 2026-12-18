import { mkdir } from "node:fs/promises";
import { startDemo } from "./site.ts";

await mkdir("artifacts", { recursive: true });
const port = Number(process.argv[2] ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Expected a port from 0 to 65535");
const demo = await startDemo(port, "artifacts/demo.sqlite");
console.log(`Daybreak Walking Club: ${demo.url}\nPractice bookings: ${demo.url}book`);
