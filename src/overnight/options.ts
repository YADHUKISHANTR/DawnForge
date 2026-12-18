import { requireCheck } from "../repair/worktree.ts";
import type { Options } from "./state.ts";

function duration(value: string) {
  const match = /^(\d+)(s|m|h)$/.exec(value);
  requireCheck(match, "Use a whole number with s, m or h, e.g. 90s, 15m or 6h");
  return Number(match[1]) * (match[2] === "h" ? 3_600_000 : match[2] === "m" ? 60_000 : 1_000);
}

export function validateOptions(options: Options) {
  const { durationMs, intervalMs, maxModelRequests, maxRepairs } = options;
  requireCheck(Number.isSafeInteger(durationMs) && durationMs >= 1_000 && durationMs <= 86_400_000,
    "--duration must be between 1s and 24h");
  requireCheck(Number.isSafeInteger(intervalMs) && intervalMs >= 30_000 && intervalMs <= 86_400_000,
    "--interval must be between 30s and 24h");
  requireCheck(Number.isSafeInteger(maxModelRequests) && maxModelRequests >= 0 && maxModelRequests <= 500,
    "--max-model-requests must be an integer from 0 to 500");
  requireCheck(Number.isSafeInteger(maxRepairs) && maxRepairs >= 0 && maxRepairs <= 2,
    "--max-repairs must be 0, 1 or 2");
  return options;
}

export function parseOptions(dev: boolean, args: string[]) {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    requireCheck(["--duration", "--interval", "--max-repairs", "--max-model-requests"].includes(key), "Unknown overnight option");
    requireCheck(!flags.has(key) && args[i + 1], `Duplicate or missing value for ${key}`);
    flags.set(key, args[i + 1]);
  }
  function integer(key: string, fallback: number) {
    const value = flags.get(key) ?? String(fallback);
    requireCheck(/^\d+$/.test(value), `${key} needs a non-negative integer`);
    return Number(value);
  }
  return validateOptions({
    durationMs: duration(flags.get("--duration") ?? (dev ? "2m" : "6h")),
    intervalMs: duration(flags.get("--interval") ?? (dev ? "1m" : "30m")),
    maxRepairs: integer("--max-repairs", dev ? 1 : 2),
    maxModelRequests: integer("--max-model-requests", dev ? 28 : 128),
  });
}
