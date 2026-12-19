import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const targets = { overflow: "demo/style.css", duplicate: "demo/booking.js", beacon: "src/game/rules.js" } as const;
export type Target = keyof typeof targets;

export class RepairError extends Error {}

export function requireCheck(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new RepairError(reason);
}

// Never resolve Git through the checkout, npm's PATH or variables loaded from .env.
const windows = process.platform === "win32";
const trustedGit = windows
  ? ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files (x86)\\Git\\cmd\\git.exe"]
  : ["/usr/bin/git", "/bin/git"];
const executable = trustedGit.find(path => statSync(path, { throwIfNoEntry: false })?.isFile() &&
  trustedGit.includes(realpathSync.native(path)));

export function runGit(cwd: string, args: string[], input?: string) {
  requireCheck(executable, "Git not found in a trusted system location");
  // Build a fresh environment: no inherited Git config, helper paths or loader overrides.
  const env = windows ? {
    PATH: `${dirname(executable)};C:\\Windows\\System32;C:\\Windows`, SystemRoot: "C:\\Windows",
    ComSpec: "C:\\Windows\\System32\\cmd.exe", NoDefaultCurrentDirectoryInExePath: "1",
  } : { PATH: "/usr/bin:/bin" };
  return execFileSync(executable, args, { cwd, env, input, shell: false, encoding: "utf8", stdio: "pipe",
    timeout: 30_000, killSignal: "SIGKILL" });
}

export function git(cwd: string, ...args: string[]) {
  return runGit(cwd, args);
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
  const original = join(root, file);
  const status = git(root, "status", "--porcelain", "--", file).trimEnd();
  // A new, uncommitted Beacon Run baseline may be staged in the disposable worktree only.
  const newGameBase = target === "beacon" && status === `?? ${file}`;
  requireCheck(!status || newGameBase, "Target has local changes");
  const stat = await lstat(original);
  requireCheck(stat.isFile() && stat.nlink === 1 && await realpath(original) === original, "Unsafe target file");
  const originalFileSha256 = hash("sha256", await readFile(original));
  const artifacts = resolve(root, "artifacts");
  await mkdir(artifacts, { recursive: true });
  requireCheck((await lstat(artifacts)).isDirectory(), "Expected local artifacts folder");
  const directory = await mkdtemp(join(artifacts, `repair-${target}-`));
  const tree = join(directory, "tree");
  console.log(`Repair workspace: ${directory}`);
  git(root, "worktree", "add", "--detach", tree, originalSha);
  const job = { root, directory, tree, originalSha, branch, target, file, originalFileSha256, ...(newGameBase ? { newGameBase: true } : {}) };
  await checkIsolation(job);
  requireCheck(!git(tree, "status", "--porcelain"), "New worktree is not clean");
  if (newGameBase) {
    const baseline = join(tree, file);
    await mkdir(dirname(baseline), { recursive: true });
    await copyFile(original, baseline);
    requireCheck(hash("sha256", await readFile(baseline)) === originalFileSha256, "Changed game baseline");
    git(tree, "add", "--", file);
  }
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
  const newGameBase = job.newGameBase === true;
  requireCheck(!newGameBase || job.target === "beacon" &&
    git(job.root, "status", "--porcelain", "--", file).trimEnd() === `?? ${file}` &&
    hash("sha256", await readFile(join(job.root, file))) === job.originalFileSha256 &&
    git(job.root, "hash-object", "--", file).trim() === git(tree, "rev-parse", `:${file}`).trim(), "Changed game baseline");
  requireCheck(changed === `${newGameBase ? "AM" : " M"} ${file}\0`, "Expected exactly one unstaged application edit, no extra files");
  const path = join(tree, file);
  const stat = await lstat(path);
  requireCheck(stat.isFile() && stat.nlink === 1 && stat.size < 64_000 && await realpath(path) === path,
    "Unsafe application file");
  const base = newGameBase ? [] : [originalSha];
  git(tree, "diff", "--check", ...base, "--");
  const diff = git(tree, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/",
    "--binary", ...base, "--", file);
  requireCheck(diff.startsWith(`diff --git a/${file} b/${file}\n`) && diff.includes("\n@@ ") &&
    !diff.includes("\nnew mode ") && !diff.includes("\nGIT binary patch"),
    "Expected a text change, not a binary or mode change");
  return { diff, patchSha256: hash("sha256", diff), fileSha256: hash("sha256", await readFile(path)) };
}
