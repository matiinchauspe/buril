import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";
// Text import: the compiled binary has no sibling config.example.toml on disk to read.
import configExample from "../config.example.toml" with { type: "text" };
import { configPath } from "./paths";

export type InitResult = { status: "written" | "unchanged"; config: string } | { fault: string };

/** Never rewritten: it will hold the user's consolidator settings. */
export function runInit(home: string, rootArg: string): InitResult {
  const root = path.resolve(rootArg);
  const file = configPath(home);

  if (existsSync(file)) {
    let current: unknown;
    try {
      current = parse(readFileSync(file, "utf8")).root;
    } catch {
      return { fault: `${file} exists but is not valid TOML; fix or remove it` };
    }
    if (current === root) return { status: "unchanged", config: file };
    return { fault: `${file} already sets root to ${String(current)}; edit it to change the root` };
  }

  mkdirSync(root, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(file, configExample.replace(/^root = .*$/m, `root = ${JSON.stringify(root)}`));
  return { status: "written", config: file };
}
