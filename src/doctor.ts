import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import { parseFrontmatter, validateFile } from "./entry";
import { RELATIONS, ULID_PATTERN } from "./format";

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
  // Ids are global ULIDs and an entry may name one from another project, so existence is checked across all of them.
  const known = new Set<string>();
  const relating: { relative: string; text: string }[] = [];
  for (const project of readdirSync(config.root)) {
    if (project.startsWith(".") || !statSync(path.join(config.root, project)).isDirectory()) continue;
    for (const folder of ["entries", "sessions"]) {
      const dir = path.join(config.root, project, folder);
      if (!exists(dir)) continue;
      for (const file of markdownFiles(dir)) {
        const relative = path.relative(config.root, file);
        checked++;
        const text = readFileSync(file, "utf8");
        for (const problem of validateFile(relative, text)) faults.push({ where: relative, problem });
        if (folder === "entries") {
          known.add(path.basename(file).split("-")[0] ?? "");
          relating.push({ relative, text });
        }
      }
    }
  }
  for (const { relative, text } of relating) {
    const parsed = parseFrontmatter(text);
    if (typeof parsed === "string") continue;
    for (const relation of RELATIONS) {
      const ids = parsed.data[relation];
      // A malformed list is already reported by validateFile.
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        if (typeof id === "string" && ULID_PATTERN.test(id) && !known.has(id)) {
          faults.push({ where: relative, problem: `\`${relation}\` names ${id}, which is not an entry` });
        }
      }
    }
  }
  return { faults, checked };
}
