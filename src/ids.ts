import { readdirSync, statSync } from "node:fs";
import path from "node:path";

/** A ULID's first 10 characters are its millisecond timestamp, so 8 alone would join saves made within a second. */
export const SHORT_ID_MIN = 8;

export function shortId(id: string, among: Iterable<string>): string {
  let length = SHORT_ID_MIN;
  for (const other of among) {
    if (other === id) continue;
    let shared = 0;
    while (shared < id.length && id[shared] === other[shared]) shared++;
    length = Math.max(length, shared + 1);
  }
  return id.slice(0, length);
}

/** Ids come from file names, the same set `doctor` checks relation targets against. */
export function entryIds(root: string): string[] {
  const ids: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith(".md")) ids.push(name.split("-")[0] ?? "");
    }
  };
  for (const project of readdirSync(root)) {
    const dir = path.join(root, project, "entries");
    if (!project.startsWith(".") && statSync(path.join(root, project)).isDirectory() && existsDir(dir)) walk(dir);
  }
  return ids;
}

function existsDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function resolveId(prefix: string, ids: readonly string[]): { id: string } | { fault: string } {
  const matches = ids.filter((id) => id.startsWith(prefix));
  if (matches.length === 1) return { id: matches[0]! };
  if (matches.length === 0) return { fault: `${prefix} names no entry` };
  return { fault: `${prefix} matches ${matches.length} entries: ${matches.sort().join(", ")}` };
}
