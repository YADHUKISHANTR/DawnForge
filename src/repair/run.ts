import { cli } from "../omega.ts";
import { reviewCandidate } from "./apply.ts";
import { generate, retry } from "./candidate.ts";
import { RepairError } from "./worktree.ts";

const args = process.argv.slice(2);
const [action, directory, flag, approval] = args;
try {
  if (args.length === 2 && (action === "overflow" || action === "duplicate" || action === "beacon")) {
    await generate(action, directory);
  } else if (args.length === 2 && action === "retry") {
    await retry(directory);
  } else if (args.length === 2 && action === "check") {
    await reviewCandidate(directory);
  } else if (args.length === 4 && action === "apply" && flag === "--approve") {
    await reviewCandidate(directory, approval);
  } else {
    throw new RepairError("Usage: repair <overflow|duplicate|beacon> artifacts/<inspection-run>, repair retry artifacts/<failed-startup>, repair check artifacts/<repair-run> or repair apply artifacts/<repair-run> --approve <patch-sha256>");
  }
} catch (error) {
  const reason = error instanceof RepairError ? error.message : "Check local evidence, Git worktree, installation and permissions";
  console.error(`Repair failed: ${reason}.`);
  process.exitCode = 1;
} finally {
  await cli.close();
}
