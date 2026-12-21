import { requireCheck } from "../repair/worktree.ts";
import { revisionPattern } from "./client.ts";

export const repository = "YADHUKISHANTR/DawnForge";
export const repositoryId = 1501734040;
export const targetBranch = "main";
export const checkName = "SonarCloud Code Analysis";
export const sonarApp = { id: 12526, slug: "sonarqubecloud" } as const;
const origin = "https://api.github.com";
const repoPath = `/repos/${repository}`;
const maxBytes = 2_000_000;

export function prNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export class GitHubPrError extends Error {
  readonly reason: "github-unavailable" | "github-rate-limited" | "github-timeout" | "github-invalid-response";
  constructor(reason: GitHubPrError["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new GitHubPrError("github-invalid-response");
  return value as Record<string, unknown>;
}

export const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 500;
export const isDate = (value: unknown): value is string => typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));

async function readJson(response: Response) {
  if (response.redirected || response.headers.get("content-type")?.split(";")[0].trim() !== "application/json" || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new GitHubPrError("github-invalid-response");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw new GitHubPrError("github-invalid-response");
      text += decoder.decode(part.value, { stream: true });
    }
    return record(JSON.parse(text + decoder.decode()));
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof SyntaxError || error instanceof TypeError) throw new GitHubPrError("github-invalid-response");
    throw error;
  } finally { reader.releaseLock(); }
}

export class GitHubPrClient {
  readonly #fetch: typeof fetch;
  readonly #timeout: number;
  constructor(transport: typeof fetch = fetch, timeoutMs = 8_000) {
    this.#fetch = transport;
    this.#timeout = timeoutMs;
  }

  async #get(path: string, query?: URLSearchParams) {
    const url = new URL(`${repoPath}/${path}`, origin);
    if (query) url.search = query.toString();
    const signal = AbortSignal.timeout(this.#timeout);
    try {
      const response = await this.#fetch(url, { method: "GET", redirect: "error", cache: "no-store", signal,
        headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "DawnForge" } });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new GitHubPrError(response.status === 429 || response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0"
          ? "github-rate-limited" : "github-unavailable");
      }
      // Never follow pagination links from a response or accept a partial check list.
      if (response.headers.has("link")) {
        void response.body?.cancel().catch(() => {});
        throw new GitHubPrError("github-invalid-response");
      }
      return await readJson(response);
    } catch (error) {
      if (signal.aborted) throw new GitHubPrError("github-timeout");
      throw error instanceof GitHubPrError ? error : new GitHubPrError("github-unavailable");
    }
  }

  pull(number: number) {
    requireCheck(prNumber(number), "Expected a positive GitHub PR number");
    return this.#get(`pulls/${number}`);
  }

  branch() { return this.#get(`branches/${targetBranch}`); }

  checks(revision: string) {
    requireCheck(revisionPattern.test(revision), "Expected an exact Git commit");
    return this.#get(`commits/${revision}/check-runs`, new URLSearchParams({ check_name: checkName, filter: "latest", per_page: "100" }));
  }
}
