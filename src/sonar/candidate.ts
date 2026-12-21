import { execFile } from "node:child_process";
import { mkdir, lstat, readFile, realpath, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { git, requireCheck, runGit, save } from "../repair/worktree.ts";
import { expectedSource, targetFile } from "./scope.ts";
import { canonicalDir, readRecord, sha256 } from "./storage.ts";
import { revisionPattern, type Issue } from "./client.ts";

const checks = [
  { name: "typecheck", args: ["node_modules/typescript/bin/tsc", "--noEmit"] },
  { name: "regression", args: ["--test", "--test-concurrency=1", "tests/inspection.test.ts", "tests/resilience.test.ts", "tests/omega-reply.test.ts"] },
] as const;
const patchOptions = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--full-index",
  "--src-prefix=a/", "--dst-prefix=b/", "--binary"];
const run = promisify(execFile);

export type Job = { root: string; directory: string; tree: string; base: string; issue: Issue; workerId: string;
  traceId: string; callId: string; tool: string };

type Scope = Pick<Job, "root" | "directory" | "tree" | "base" | "issue">;

export function worktree(root: string, directory: string, name: "tree" | "verify-tree", base: string) {
  requireCheck(revisionPattern.test(base), "Expected exact base commit");
  const tree = join(canonicalDir(directory), name);
  git(root, "-c", `core.hooksPath=${join(directory, "no-hooks")}`, "worktree", "add", "--detach", tree, base);
  requireCheck(!git(tree, "status", "--porcelain=v1", "--ignored", "--untracked-files=all"), "New SonarQube worktree is not clean");
  return tree;
}

export async function candidateDiff(job: Scope) {
  const { tree, root, base, issue } = job;
  requireCheck(await realpath(tree) === tree && tree === join(canonicalDir(job.directory), "tree") && tree !== root &&
    await realpath(git(tree, "rev-parse", "--show-toplevel").trim()) === tree &&
    git(tree, "rev-parse", "--abbrev-ref", "HEAD").trim() === "HEAD" && git(tree, "rev-parse", "HEAD").trim() === base &&
    git(root, "rev-parse", "HEAD").trim() === base && !git(root, "status", "--porcelain", "--", targetFile),
  "Expected an isolated detached SonarQube worktree and unchanged source revision");
  const path = join(tree, targetFile);
  const stat = await lstat(path);
  requireCheck(stat.isFile() && stat.nlink === 1 && stat.size < 64_000 && await realpath(path) === path, "Unsafe SonarQube target file");
  requireCheck(git(tree, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored") === ` M ${targetFile}\0`,
    "Expected exactly one unstaged edit and no extra files");
  const before = git(tree, "show", `${base}:${targetFile}`);
  const actual = await readFile(path);
  const expected = expectedSource(issue, before);
  // Git may check out a canonical LF blob with CRLF on Windows. The byte comparisons still allow only the exact rewrite.
  requireCheck(expected !== undefined && (actual.equals(Buffer.from(expected)) ||
    actual.equals(Buffer.from(expected.replaceAll(/(?<!\r)\n/g, "\r\n")))), "Patch exceeds the supported SonarQube rewrite");
  git(tree, "diff", "--check", base, "--");
  const diff = git(tree, "diff", ...patchOptions, base, "--");
  requireCheck(diff.startsWith(`diff --git a/${targetFile} b/${targetFile}\n`) && diff.includes("\n@@ ") &&
    !diff.includes("\nnew mode ") && !diff.includes("\nGIT binary patch"), "Expected one text patch, not a mode or binary change");
  return { diff, patchSha256: sha256(diff) };
}

export function branchCommit(root: string, branch: string) {
  return git(root, "rev-parse", "--verify", `refs/heads/${branch}^{commit}`).trim();
}

export function bindCommit(root: string, base: string, revision: string, patchSha256: string) {
  requireCheck(revisionPattern.test(base) && revisionPattern.test(revision) &&
    git(root, "rev-list", "--parents", "-n", "1", revision).trim() === `${revision} ${base}`,
  "Candidate must be a single commit directly on the verified base");
  const committed = git(root, "diff", ...patchOptions, base, revision, "--");
  requireCheck(sha256(committed) === patchSha256, "Candidate commit does not contain exactly the verified patch");
}

function verificationEnv() {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "SystemRoot", "USERPROFILE", "HOME", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

export function receiptHashes(directory: string) {
  return Object.fromEntries(["inspection.json", "decision.json", "tirion.json"].map(file => [file, sha256(readRecord(directory, file)!)]));
}

export async function verify(job: Job) {
  const { root, directory, base, issue, workerId, traceId, callId, tool } = job;
  const { diff, patchSha256 } = await candidateDiff(job);
  const receipts = receiptHashes(directory);
  const startedAt = new Date().toISOString();
  const recorded: { name: string; exitCode: number; stdoutSha256: string; stderrSha256: string }[] = [];
  await writeFile(join(directory, "candidate.patch"), diff, { flag: "wx" });
  let passed = false;
  try {
    await mkdir(join(directory, "no-hooks"), { recursive: true });
    const tree = worktree(root, directory, "verify-tree", base);
    const deps = join(tree, "node_modules");
    let linked = false;
    try {
      runGit(tree, ["apply", "--check", "--whitespace=error", "-"], diff);
      runGit(tree, ["apply", "--whitespace=error", "-"], diff);
      requireCheck(git(tree, "diff", ...patchOptions, base, "--") === diff, "Verification tree differs from exact patch");
      await symlink(await realpath(join(root, "node_modules")), deps, process.platform === "win32" ? "junction" : "dir");
      linked = true;
      for (const check of checks) {
        const { stdout, stderr } = await run(process.execPath, [...check.args], { cwd: tree, env: verificationEnv(),
          windowsHide: true, maxBuffer: 2_000_000, timeout: 240_000, killSignal: "SIGKILL" }).catch(error => {
          recorded.push({ name: check.name, exitCode: typeof error.code === "number" ? error.code : -1,
            stdoutSha256: sha256(error.stdout ?? ""), stderrSha256: sha256(error.stderr ?? "") });
          requireCheck(false, `Independent SonarQube candidate ${check.name} failed`);
        });
        recorded.push({ name: check.name, exitCode: 0, stdoutSha256: sha256(stdout), stderrSha256: sha256(stderr) });
      }
    } finally {
      if (linked) await unlink(deps);
      // Discard only this new verifier tree, never the worker's worktree or any other candidate.
      git(root, "worktree", "remove", "--force", tree);
    }
    requireCheck((await candidateDiff(job)).diff === diff && sha256(readRecord(directory, "candidate.patch")!) === patchSha256 &&
      JSON.stringify(receiptHashes(directory)) === JSON.stringify(receipts), "Candidate or receipts changed during verification");
    passed = true;
  } finally {
    await save(directory, "verification.json", { base, issue: issue.key, file: targetFile, patchSha256,
      workerId, traceId, callId, tool, receipts, startedAt, finishedAt: new Date().toISOString(), checks: recorded, passed,
      status: passed ? "local-verification-passed" : "local-verification-failed" });
  }
  return patchSha256;
}
