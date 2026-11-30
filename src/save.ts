import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import { spawnConsolidator } from "./consolidate";
import { validateFile } from "./entry";
import { backoffLeft } from "./failures";
import { ENTRY_TYPES, projectFault, RELATIONS, scalar, topicFault, type Relation } from "./format";
import { entryIds, resolveId } from "./ids";
import { mintUlid } from "./ulid";

export interface SaveInput {
  session: boolean;
  type?: string;
  title: string;
  project: string;
  topic?: string;
  body: string;
  agent: string;
  model?: string;
  sessionId?: string;
  relations: Partial<Record<Relation, string[]>>;
  keywordsEs: string[];
  see?: string;
}

function isoWithOffset(date: Date): string {
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(offset / 60)}:${pad(offset % 60)}`
  );
}

export function slugify(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "entry";
}

export function render(input: SaveInput, id: string, created: string): string {
  const source = [`agent: ${scalar(input.agent)}`];
  if (input.model) source.push(`model: ${scalar(input.model)}`);
  if (input.sessionId) source.push(`session: ${scalar(input.sessionId)}`);

  const lines = ["---", `id: ${id}`];
  if (!input.session) lines.push(`type: ${input.type}`);
  lines.push(`title: ${scalar(input.title)}`, `project: ${scalar(input.project)}`);
  if (!input.session) lines.push(`topic: ${scalar(input.topic ?? "")}`);
  lines.push(`created: ${created}`, `source: { ${source.join(", ")} }`);
  for (const relation of RELATIONS) {
    const ids = input.relations[relation];
    if (ids?.length) lines.push(`${relation}: [${ids.join(", ")}]`);
  }
  if (input.keywordsEs.length) lines.push(`keywords_es: [${input.keywordsEs.map(scalar).join(", ")}]`);
  if (input.see) lines.push(`see: ${scalar(input.see)}`);
  lines.push("---", input.body.replace(/\s+$/, ""), "");
  return lines.join("\n");
}

function resolveRelations(
  root: string,
  named: SaveInput["relations"],
): Partial<Record<Relation, string[]>> | { fault: string } {
  if (!RELATIONS.some((r) => named[r]?.length)) return {};
  const known = entryIds(root);
  const resolved: Partial<Record<Relation, string[]>> = {};
  for (const relation of RELATIONS) {
    const ids: string[] = [];
    for (const prefix of named[relation] ?? []) {
      const found = resolveId(prefix, known);
      if ("fault" in found) return { fault: `--${relation} ${found.fault}` };
      ids.push(found.id);
    }
    resolved[relation] = ids;
  }
  return resolved;
}

/** Validating the rendered file before writing means `save` can never leave a file `doctor` rejects. */
export function runSave(home: string, input: SaveInput): { file: string } | { fault: string } {
  const config = loadConfig(home);
  if ("fault" in config) return { fault: config.fault };
  const nameFault = projectFault(input.project) ?? (input.session ? null : topicFault(input.topic ?? ""));
  if (nameFault) return { fault: nameFault };
  if (!input.session && !(ENTRY_TYPES as readonly string[]).includes(input.type ?? "")) {
    return { fault: `--type must be one of ${ENTRY_TYPES.join(", ")}` };
  }
  const relations = resolveRelations(config.root, input.relations);
  if ("fault" in relations) return relations;

  const now = new Date();
  const id = mintUlid(now.getTime());
  const created = isoWithOffset(now);
  const year = created.slice(0, 4);
  const month = created.slice(5, 7);
  const folder = input.session ? "sessions" : "entries";
  const name = input.session ? `${id}.md` : `${id}-${slugify(input.title)}.md`;
  const relative = path.join(input.project, folder, year, month, name);
  const text = render({ ...input, relations }, id, created);

  const faults = validateFile(relative, text);
  if (faults.length) return { fault: `not saved, the entry would be malformed: ${faults.join("; ")}` };

  const file = path.join(config.root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, { flag: "wx" });
  if (
    !input.session &&
    config.small &&
    config.large &&
    backoffLeft(home, input.project, input.topic!, config.backoffMs) === 0
  ) {
    spawnConsolidator(home, input.project, input.topic!);
  }
  return { file };
}
