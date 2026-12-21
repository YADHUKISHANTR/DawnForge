import { requireCheck } from "../repair/worktree.ts";
import type { Engine, Options } from "./state.ts";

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
  const { engines, gameActions, gameTimeoutMs, sonar } = options;
  requireCheck(sonar === undefined || sonar === "inspect", "--sonar accepts only inspect (read-only)");
  requireCheck(engines === undefined || Array.isArray(engines) && engines.length > 0 && engines.length <= 3 &&
    engines.every(engine => ["ui", "resilience", "game"].includes(engine)) && new Set(engines).size === engines.length, "Invalid inspection engines");
  requireCheck(gameActions === undefined || Number.isInteger(gameActions) && gameActions >= 1 && gameActions <= 30, "--game-actions must be 1–30");
  requireCheck(gameTimeoutMs === undefined || Number.isInteger(gameTimeoutMs) && gameTimeoutMs >= 1_000 && gameTimeoutMs <= 240_000,
    "--game-timeout must be between 1s and 4m");
  return options;
}

export function parseOptions(dev: boolean, args: string[]) {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    requireCheck(["--duration", "--interval", "--max-repairs", "--max-model-requests", "--engines", "--game-actions", "--game-timeout", "--sonar"].includes(key), "Unknown overnight option");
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
    ...(flags.has("--engines") && { engines: (flags.get("--engines") === "all" ? "ui,resilience,game" : flags.get("--engines")!).split(",") as Engine[] }),
    ...(flags.has("--game-actions") && { gameActions: integer("--game-actions", 8) }),
    ...(flags.has("--game-timeout") && { gameTimeoutMs: duration(flags.get("--game-timeout")!) }),
    ...(flags.has("--sonar") && { sonar: flags.get("--sonar") as Options["sonar"] }),
  });
}
