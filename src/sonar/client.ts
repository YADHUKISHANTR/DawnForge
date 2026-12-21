export const sonarProject = "YADHUKISHANTR_DawnForge";
const origin = "https://sonarcloud.io";
export const revisionPattern = /^[a-f0-9]{40}$/;
export const issueKeyPattern = /^[\w-]{1,100}$/;
export const candidateBranch = /^dawnforge-sonar\/[a-z0-9][a-z0-9-]{0,62}$/;
const severities = ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"] as const;
const gates = ["OK", "ERROR", "WARN", "NONE"] as const;
const paths = ["issues/search", "project_analyses/search", "qualitygates/project_status", "project_branches/list"] as const;
const maxBytes = 2_000_000;
const pageSize = 100;
const maxPages = 3;

type Failure = "invalid-response" | "authentication" | "rate-limited" | "timeout" | "unavailable" |
  "not-found" | "inconsistent-snapshot" | "invalid-token";

export class SonarError extends Error {
  readonly code: Failure;
  constructor(code: Failure) {
    super(`SonarQube Cloud: ${code}`);
    this.code = code;
  }
}

function valid(ok: unknown): asserts ok {
  if (!ok) throw new SonarError("invalid-response");
}
function object(input: unknown): Record<string, unknown> {
  valid(input && typeof input === "object" && !Array.isArray(input));
  return input as Record<string, unknown>;
}
function integer(value: unknown, min = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}
function text(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

export function parseIssue(input: unknown) {
  const { key, project, component, rule, severity, issueStatus, type, line, textRange, message } = object(input);
  valid(project === sonarProject && text(key, issueKeyPattern) &&
    text(component, /^[^\x00-\x1f\x7f\\]{1,600}$/) && (component === project || component.startsWith(`${project}:`)) &&
    text(rule, /^[\w.-]{1,80}:[\w.-]{1,120}$/) && text(severity, /^(BLOCKER|CRITICAL|MAJOR|MINOR|INFO)$/) &&
    (issueStatus === "OPEN" || issueStatus === "CONFIRMED") && text(type, /^(CODE_SMELL|BUG|VULNERABILITY)$/) &&
    typeof message === "string" && message.length > 0 && message.length <= 4_000 && (line === undefined || integer(line, 1)));
  const file = component === project ? null : component.slice(project.length + 1);
  valid(file === null || file.split("/").every(segment => segment && segment !== "." && segment !== ".." && !segment.includes(":")));
  let location = null;
  if (textRange !== undefined) {
    const { startLine, endLine, startOffset, endOffset } = object(textRange);
    valid(integer(startLine, 1) && integer(endLine, startLine) && integer(startOffset) && integer(endOffset) &&
      (startLine < endLine || endOffset >= startOffset) && (line === undefined || line === startLine));
    location = { startLine, endLine, startOffset, endOffset };
  }
  return { key, project, file, rule, severity: severity as typeof severities[number], status: issueStatus,
    type, message, line: line ?? location?.startLine ?? null, location };
}
export type Issue = ReturnType<typeof parseIssue>;

export function parseAnalysis(input: unknown) {
  const { key, date, revision } = object(input);
  valid(text(key, issueKeyPattern) && text(date, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:?\d\d)$/) &&
    Number.isFinite(Date.parse(date)) && (revision === undefined || text(revision, revisionPattern)));
  return { id: key, date: new Date(date).toISOString(), revision: revision ?? null };
}
export type Analysis = ReturnType<typeof parseAnalysis>;
export type Gate = typeof gates[number];
export type Inspection = {
  project: typeof sonarProject; source: typeof origin; fetchedAt: string; analysis: Analysis | null;
  mainGate: Gate | null; total: number; truncated: boolean; issues: Issue[];
};

export function parseInspection(input: unknown): Inspection {
  const r = object(input);
  valid(r.project === sonarProject && r.source === origin && typeof r.fetchedAt === "string" &&
    Number.isFinite(Date.parse(r.fetchedAt)) && integer(r.total) && Array.isArray(r.issues) &&
    r.issues.length === Math.min(r.total, pageSize * maxPages) && r.truncated === (r.issues.length < r.total) &&
    (r.mainGate === null || gates.includes(r.mainGate as Gate)));
  const a = r.analysis === null ? null : object(r.analysis);
  const analysis = a && parseAnalysis({ key: a.id, date: a.date, revision: a.revision ?? undefined });
  const issues = r.issues.map(raw => {
    const i = object(raw);
    valid(i.file === null || typeof i.file === "string");
    return parseIssue({ key: i.key, project: i.project, component: i.file === null ? r.project : `${r.project}:${i.file}`,
      rule: i.rule, severity: i.severity, issueStatus: i.status, type: i.type, message: i.message,
      line: i.line ?? undefined, textRange: i.location ?? undefined });
  });
  valid(new Set(issues.map(i => i.key)).size === issues.length && (analysis || r.mainGate === null));
  return { project: sonarProject, source: origin, fetchedAt: r.fetchedAt, analysis, mainGate: r.mainGate as Gate | null,
    total: r.total, truncated: r.truncated as boolean, issues };
}

async function json(response: Response) {
  valid(response.headers.get("content-type")?.split(";")[0].trim() === "application/json" && response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let raw = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.length;
      valid(total <= maxBytes);
      raw += decoder.decode(chunk.value, { stream: true });
    }
    return object(JSON.parse(raw + decoder.decode()));
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof SyntaxError || error instanceof TypeError) throw new SonarError("invalid-response");
    throw error;
  } finally { reader.releaseLock(); }
}

export class SonarClient {
  readonly #transport: typeof fetch;
  readonly #token: string | undefined;
  readonly #timeoutMs: number;

  constructor(transport: typeof fetch = fetch, token = process.env.DAWNFORGE_SONAR_TOKEN, timeoutMs = 8_000) {
    this.#transport = transport;
    this.#token = token;
    this.#timeoutMs = timeoutMs;
  }

  private async get(path: typeof paths[number], params: Record<string, string>) {
    valid(paths.includes(path));
    if (this.#token && !/^[A-Za-z0-9_.-]{20,512}$/.test(this.#token)) throw new SonarError("invalid-token");
    const url = new URL(`/api/${path}`, origin);
    url.search = new URLSearchParams(params).toString();
    const signal = AbortSignal.timeout(this.#timeoutMs);
    try {
      const response = await this.#transport(url, { method: "GET", redirect: "error", cache: "no-store", signal,
        headers: { Accept: "application/json", ...(this.#token && { Authorization: `Bearer ${this.#token}` }) } });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        const code = response.status;
        throw new SonarError(code === 401 || code === 403 ? "authentication" : code === 429 ? "rate-limited" :
          code === 404 ? "not-found" : "unavailable");
      }
      const data = await json(response);
      valid(!this.#token || !JSON.stringify(data).includes(this.#token));
      return data;
    } catch (error) {
      if (signal.aborted) throw new SonarError("timeout");
      if (error instanceof SonarError) throw error;
      throw new SonarError("unavailable");
    }
  }

  async latestAnalysis(branch?: string) {
    valid(branch === undefined || candidateBranch.test(branch));
    const data = await this.get("project_analyses/search", { project: sonarProject, ps: "1", ...(branch && { branch }) });
    valid(Array.isArray(data.analyses) && data.analyses.length <= 1);
    return data.analyses.length ? parseAnalysis(data.analyses[0]) : null;
  }

  async gate(analysisId: string) {
    valid(issueKeyPattern.test(analysisId));
    const data = await this.get("qualitygates/project_status", { analysisId });
    const { status } = object(data.projectStatus);
    valid(gates.includes(status as Gate));
    return status as Gate;
  }

  async isCandidateBranch(branch: string) {
    valid(candidateBranch.test(branch));
    const data = await this.get("project_branches/list", { project: sonarProject });
    valid(Array.isArray(data.branches));
    const entries = data.branches.map(object);
    valid(entries.every(item => typeof item.name === "string" && typeof item.isMain === "boolean"));
    const matches = entries.filter(item => item.name === branch);
    return matches.length === 1 && matches[0].isMain === false;
  }

  async inspect(): Promise<Inspection> {
    const analysis = await this.latestAnalysis();
    const issues: Issue[] = [];
    const keys = new Set<string>();
    let total = 0;
    for (let i = 1; i <= maxPages; i++) {
      const data = await this.get("issues/search", { componentKeys: sonarProject, issueStatuses: "OPEN,CONFIRMED",
        s: "SEVERITY", asc: "false", p: String(i), ps: String(pageSize) });
      const paging = object(data.paging);
      valid(paging.pageIndex === i && paging.pageSize === pageSize && integer(paging.total) && Array.isArray(data.issues));
      if (i > 1 && paging.total !== total) throw new SonarError("inconsistent-snapshot");
      total = paging.total;
      valid(data.issues.length === Math.min(pageSize, Math.max(0, total - issues.length)));
      for (const input of data.issues) {
        const issue = parseIssue(input);
        if (keys.has(issue.key)) throw new SonarError("inconsistent-snapshot");
        keys.add(issue.key);
        issues.push(issue);
      }
      if (issues.length >= total) break;
    }
    const mainGate = analysis ? await this.gate(analysis.id).catch(error => {
      if (error instanceof SonarError && error.code === "not-found") return null;
      throw error;
    }) : null;
    const latest = await this.latestAnalysis();
    if (latest?.id !== analysis?.id || latest?.revision !== analysis?.revision) throw new SonarError("inconsistent-snapshot");
    issues.sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity) || a.key.localeCompare(b.key, "en"));
    return { project: sonarProject, source: origin, fetchedAt: new Date().toISOString(), analysis,
      mainGate, total, truncated: issues.length < total, issues };
  }
}
