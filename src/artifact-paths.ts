import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { requireCheck } from "./repair/worktree.ts";

export const runPattern = /^overnight-[a-zA-Z0-9]{6}$/;
export const repairPattern = /^repair-(duplicate|overflow|beacon)-[a-zA-Z0-9]{6}$/;
export const scanPattern = /^(run|resilience|game)-[a-zA-Z0-9]{6}$/;
export const attemptPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function workspaceArtifacts() {
  return join(realpathSync.native("."), "artifacts");
}

function canonicalDirectory(path: string) {
  requireCheck(lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && realpathSync.native(path) === path,
    "Unknown or unsafe artifact directory");
  return path;
}

function regularFile(path: string, optional: boolean, limit: number) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat && optional) return undefined;
  requireCheck(stat?.isFile() && stat.nlink === 1 && stat.size <= limit && realpathSync.native(path) === path,
    "Missing or unsafe artifact file");
  return path;
}

const dashboardFiles = new Map([
  "dashboard-failure.json", "inspection.json", "summary.json", "candidate.patch", "source.json", "verification.json",
  "candidate.json", "failure.json", "applied.json", "rejected.json", "approval.json", "omega-plan.json",
  "omega-delegation.json", "tirion.json", "bookings.sqlite",
].map(name => [name, name]));

// An identifier selects a server-observed directory entry, not a caller-supplied path.
export class ArtifactDirectory {
  readonly #root: string;
  readonly #parts: readonly string[];

  private constructor(root: string, parts: readonly string[]) {
    this.#root = root;
    this.#parts = parts;
  }

  // Production callers use the fixed workspace root; overnight tests may supply their own local root.
  static root(trustedRoot = workspaceArtifacts()) {
    return new ArtifactDirectory(canonicalDirectory(resolve(trustedRoot)), []);
  }

  get id() { return this.#parts.at(-1); }

  path() {
    let path = canonicalDirectory(this.#root);
    for (const part of this.#parts) path = canonicalDirectory(join(path, part));
    return path;
  }

  child(id: string): ArtifactDirectory {
    const allowed = this.#parts.length === 0 ? [runPattern, repairPattern, scanPattern] :
      this.#parts.length === 1 && repairPattern.test(this.#parts[0]) ? [scanPattern] : [];
    requireCheck(typeof id === "string" && allowed.some(pattern => pattern.test(id)), "Invalid artifact ID");
    const parent = this.path();
    const entry = readdirSync(parent, { withFileTypes: true }).find(item => item.name === id && item.isDirectory());
    requireCheck(entry, "Unknown or unsafe artifact directory");
    const path = canonicalDirectory(join(parent, entry.name));
    requireCheck(dirname(path) === parent, "Artifact directory escapes its parent");
    return new ArtifactDirectory(this.#root, [...this.#parts, entry.name]);
  }

  dashboardFile(name: string, optional = false) {
    const fixed = dashboardFiles.get(name);
    requireCheck(fixed, "Invalid artifact filename");
    return regularFile(join(this.path(), fixed), optional, 32_000_000);
  }

  screenshot(name: string) {
    requireCheck(typeof name === "string" && /^[a-zA-Z0-9_-]+\.png$/.test(name) &&
      !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i.test(name), "Invalid screenshot filename");
    const dir = this.path();
    const entry = readdirSync(dir, { withFileTypes: true }).find(item => item.name === name && item.isFile());
    requireCheck(entry, "Missing or unsafe screenshot");
    return regularFile(join(dir, entry.name), false, 32_000_000)!;
  }

  checkpoint() {
    requireCheck(this.id && runPattern.test(this.id), "Expected overnight run directory");
    return regularFile(join(this.path(), "checkpoint.json"), false, Infinity)!;
  }

  attempt(token: string) {
    requireCheck(this.id && runPattern.test(this.id) && attemptPattern.test(token), "Invalid attempt ID");
    return regularFile(join(this.path(), `${token}.json`), true, Infinity);
  }

  sqlite(kind: "owner" | "bookings") {
    const dir = this.path();
    const owner = kind === "owner";
    requireCheck(owner ? !this.id || runPattern.test(this.id) : this.id?.startsWith("resilience-"), "Invalid database directory");
    // Absolute native filename, never a URI. The filename and all SQLite options are server controlled.
    const path = join(dir, owner ? "owner.sqlite" : "bookings.sqlite");
    regularFile(path, owner, owner ? Infinity : 32_000_000);
    for (const suffix of ["-journal", "-wal", "-shm"]) regularFile(path + suffix, true, Infinity);
    return path;
  }
}
