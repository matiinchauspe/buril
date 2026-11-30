import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import { validateFile } from "./entry";

export interface Fault {
  where: string;
  problem: string;
}

function markdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...markdownFiles(full));
    else if (name.endsWith(".md")) out.push(full);
  }
  return out;
}

function exists(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function runDoctor(home: string): { faults: Fault[]; checked: number } {
  const config = loadConfig(home);
  if ("fault" in config) return { faults: [{ where: "config", problem: config.fault }], checked: 0 };

  const faults: Fault[] = [];
  for (const key of ["small", "large"] as const) {
    if (config[key] === undefined) {
      faults.push({
        where: "config",
        problem: `no \`[consolidator] ${key}\` command; the consolidator picks between a \`small\` and a \`large\` model`,
      });
    }
  }
  let checked = 0;
  for (const project of readdirSync(config.root)) {
    if (project.startsWith(".") || !statSync(path.join(config.root, project)).isDirectory()) continue;
    for (const folder of ["entries", "sessions"]) {
      const dir = path.join(config.root, project, folder);
      if (!exists(dir)) continue;
      for (const file of markdownFiles(dir)) {
        const relative = path.relative(config.root, file);
        checked++;
        for (const problem of validateFile(relative, readFileSync(file, "utf8"))) {
          faults.push({ where: relative, problem });
        }
      }
    }
  }
  return { faults, checked };
}
