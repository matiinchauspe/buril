import { existsSync, readFileSync, statSync } from "node:fs";
import { parse } from "smol-toml";
import { configPath } from "./paths";

/** Optional so a root-only config still searches and saves; doctor reports a missing command. */
export interface Config {
  root: string;
  small?: string;
  large?: string;
  /** Always set: a config written before the key existed gets the default. */
  timeoutMs: number;
  backoffMs: number;
}

/** Slow cold-start model call fits; a stalled login prompt must not hang for a day. */
export const DEFAULT_TIMEOUT_SECONDS = 300;
/** A one-off blip costs a minute; a lost login doubles its way to about an hour between attempts. */
export const DEFAULT_BACKOFF_SECONDS = 60;

function positiveSeconds(section: Record<string, unknown>, key: string, fallback: number): number | null {
  const value = section[key] ?? fallback;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value * 1000 : null;
}

/** Returns the fault instead of throwing: `doctor` reports it, other commands print it as one stderr line. */
export function loadConfig(home: string): Config | { fault: string } {
  const file = configPath(home);
  if (!existsSync(file)) return { fault: `no config at ${file}; run \`buril init --root <path>\`` };
  let table: Record<string, unknown>;
  try {
    table = parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { fault: `${file} is not valid TOML: ${(error as Error).message}` };
  }
  const root = table.root;
  if (typeof root !== "string" || root.trim() === "") return { fault: `${file} has no \`root\` string` };
  if (!existsSync(root) || !statSync(root).isDirectory()) return { fault: `root ${root} is not a directory` };
  const consolidator = table.consolidator;
  const section =
    typeof consolidator === "object" && consolidator !== null && !Array.isArray(consolidator)
      ? (consolidator as Record<string, unknown>)
      : {};
  const commands: { small?: string; large?: string } = {};
  for (const key of ["small", "large"] as const) {
    const command = section[key];
    if (command === undefined) continue;
    if (typeof command !== "string" || command.trim() === "") {
      return { fault: `${file} has a \`[consolidator] ${key}\` that is not a non-empty string` };
    }
    commands[key] = command;
  }
  const timeoutMs = positiveSeconds(section, "timeout", DEFAULT_TIMEOUT_SECONDS);
  if (timeoutMs === null) return { fault: `${file} has a \`[consolidator] timeout\` that is not a positive number of seconds` };
  const backoffMs = positiveSeconds(section, "backoff", DEFAULT_BACKOFF_SECONDS);
  if (backoffMs === null) return { fault: `${file} has a \`[consolidator] backoff\` that is not a positive number of seconds` };
  return { root, ...commands, timeoutMs, backoffMs };
}
