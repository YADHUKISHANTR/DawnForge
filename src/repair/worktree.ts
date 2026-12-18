import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const targets = { overflow: "demo/style.css", duplicate: "demo/booking.js" } as const;
export type Target = keyof typeof targets;

export class RepairError extends Error {}

export function requireCheck(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new RepairError(reason);
}

export function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export async function save(directory: string, name: string, value: unknown) {
  await writeFile(join(directory, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
}

export async function projectRoot(input = ".") {
  const root = await realpath(input);
  requireCheck(!process.env.GIT_DIR && !process.env.GIT_WORK_TREE && !process.env.GIT_INDEX_FILE, "Unexpected Git overrides");
  requireCheck(await realpath(git(root, "rev-parse", "--show-toplevel").trim()) === root, "Run from repository root");
  return root;
}

export async function prepare(target: Target, input = ".") {
  const root = await projectRoot(input);
  const originalSha = git(root, "rev-parse", "HEAD").trim();
  const branch = git(root, "rev-parse", "--abbrev-ref", "HEAD").trim();
  requireCheck(!git(root, "status", "--porcelain", "--", "demo"), "Dirty demo: refusing to mix revisions");
  const file = targets[target];
  const originalFileSha256 = hash("sha256", await readFile(join(root, file)));
  const artifacts = resolve(root, "artifacts");
  await mkdir(artifacts, { recursive: true });
  requireCheck((await lstat(artifacts)).isDirectory(), "Expected local artifacts folder");
  const directory = await mkdtemp(join(artifacts, `repair-${target}-`));
  const tree = join(directory, "tree");
  console.log(`Repair workspace: ${directory}`);
  git(root, "worktree", "add", "--detach", tree, originalSha);
  const job = { root, directory, tree, originalSha, branch, target, file, originalFileSha256 };
  await checkIsolation(job);
  requireCheck(!git(tree, "status", "--porcelain"), "New worktree is not clean");
  return job;
}

export type Job = Awaited<ReturnType<typeof prepare>>;

async function checkIsolation(job: Job) {
  const { root, tree, originalSha } = job;
  requireCheck(job.file === targets[job.target] && await realpath(tree) === tree && tree !== root &&
    git(root, "rev-parse", "--abbrev-ref", "HEAD").trim() === job.branch &&
    await realpath(git(tree, "rev-parse", "--show-toplevel").trim()) === tree &&
    git(tree, "rev-parse", "--abbrev-ref", "HEAD").trim() === "HEAD" &&
    git(tree, "rev-parse", "HEAD").trim() === originalSha && git(root, "rev-parse", "HEAD").trim() === originalSha,
  "Expected an isolated, detached worktree at the original commit");
}

export async function candidateDiff(job: Job) {
  await checkIsolation(job);
  const { tree, file, originalSha } = job;
  const changed = git(tree, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored");
  requireCheck(changed === ` M ${file}\0`, "Expected exactly one unstaged application edit, no extra files");
  const path = join(tree, file);
  const stat = await lstat(path);
  requireCheck(stat.isFile() && stat.nlink === 1 && stat.size < 64_000 && await realpath(path) === path,
    "Unsafe application file");
  git(tree, "diff", "--check", originalSha, "--");
  const diff = git(tree, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/",
    "--binary", originalSha, "--", file);
  requireCheck(diff.startsWith(`diff --git a/${file} b/${file}\n`) && diff.includes("\n@@ ") &&
    !diff.includes("\nnew mode ") && !diff.includes("\nGIT binary patch"),
    "Expected a text change, not a binary or mode change");
  return { diff, patchSha256: hash("sha256", diff), fileSha256: hash("sha256", await readFile(path)) };
}
