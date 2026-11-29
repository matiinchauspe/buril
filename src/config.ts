import { existsSync, readFileSync, statSync } from "node:fs";
import { parse } from "smol-toml";
import { configPath } from "./paths";

export interface Config {
  root: string;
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
  return { root };
}
