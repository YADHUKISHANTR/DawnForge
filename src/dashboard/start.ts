import { startDashboard } from "./server.ts";

try {
  const dashboard = await startDashboard(4317);
  console.log(`DawnForge · Open this private local link (do not share):\n${dashboard.url}`);
  process.once("SIGINT", () => dashboard.close());
  process.once("SIGTERM", () => dashboard.close());
} catch {
  console.error("Dashboard startup failed. Check the repository root, artifacts folder and port 4317.");
  process.exitCode = 1;
}
