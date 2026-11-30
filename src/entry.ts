import path from "node:path";
import {
  CREATED_PATTERN,
  ENTRY_TYPES,
  type Kind,
  RELATIONS,
  projectFault,
  SLUG_PATTERN,
  topicFault,
  ULID_PATTERN,
} from "./format";

export interface Parsed {
  data: Record<string, unknown>;
  body: string;
}

export function parseFrontmatter(text: string): Parsed | string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!match) return "no frontmatter: the file must open with a --- block";
  let data: unknown;
  try {
    data = Bun.YAML.parse(match[1] ?? "");
  } catch (error) {
    return `frontmatter is not valid YAML: ${(error as Error).message}`;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return "frontmatter is not a mapping";
  }
  return { data: data as Record<string, unknown>, body: match[2] ?? "" };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function validateSource(value: unknown, faults: string[]): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    faults.push("`source` must be a mapping like { agent, model, session }");
    return;
  }
  const source = value as Record<string, unknown>;
  if (!isNonEmptyString(source.agent)) faults.push("`source.agent` is missing");
  for (const key of ["model", "session"]) {
    const v = source[key];
    if (v !== undefined && typeof v !== "string" && typeof v !== "number") {
      faults.push(`\`source.${key}\` must be a string`);
    }
  }
}

export function locate(relative: string): { project: string; kind: Kind; year: string; month: string; file: string } | string {
  const parts = relative.split(path.sep);
  const [project, folder, year, month, file, ...rest] = parts;
  if (!project || !file || rest.length > 0 || (folder !== "entries" && folder !== "sessions")) {
    return "not at <project>/(entries|sessions)/<YYYY>/<MM>/<file>.md";
  }
  if (!/^\d{4}$/.test(year ?? "") || !/^\d{2}$/.test(month ?? "")) return "the YYYY/MM folders are not a year and a month";
  return { project, kind: folder === "entries" ? "entry" : "session", year: year!, month: month!, file };
}

/** The path is authoritative: a frontmatter that disagrees with it is the fault. */
export function validateFile(relative: string, text: string): string[] {
  const where = locate(relative);
  if (typeof where === "string") return [where];
  const projectProblem = projectFault(where.project);
  if (projectProblem) return [projectProblem];

  const parsed = parseFrontmatter(text);
  if (typeof parsed === "string") return [parsed];
  const { data, body } = parsed;
  const { kind } = where;
  const faults: string[] = [];

  const name = /^([^-.]+)(?:-(.+))?\.md$/.exec(where.file);
  const fileUlid = name?.[1] ?? "";
  const slug = name?.[2];
  if (!ULID_PATTERN.test(fileUlid)) faults.push("the file name does not start with a valid ULID");
  if (kind === "entry" && (slug === undefined || !SLUG_PATTERN.test(slug))) {
    faults.push("the file name must be <ULID>-<slug>.md with a lowercase ASCII slug");
  }
  if (kind === "session" && slug !== undefined) faults.push("a session file is named <ULID>.md, with no slug");

  if (!isNonEmptyString(data.id) || !ULID_PATTERN.test(data.id)) faults.push("`id` is not a valid ULID");
  else if (data.id !== fileUlid) faults.push("`id` differs from the ULID in the file name");

  if (kind === "entry") {
    if (!(ENTRY_TYPES as readonly unknown[]).includes(data.type)) {
      faults.push(`\`type\` must be one of ${ENTRY_TYPES.join(", ")}`);
    }
    if (typeof data.topic !== "string") faults.push("`topic` is missing or not a plain page name");
    else {
      const fault = topicFault(data.topic);
      if (fault) faults.push(`\`topic\` is invalid: ${fault}`);
    }
  } else if (data.type !== undefined) {
    faults.push("a session summary carries no `type`");
  }

  if (!isNonEmptyString(data.title)) faults.push("`title` is missing");

  if (!isNonEmptyString(data.project)) faults.push("`project` is missing");
  else if (data.project !== where.project) {
    faults.push(`\`project\` is "${data.project}" but the file sits under "${where.project}"`);
  }

  if (typeof data.created !== "string" || !CREATED_PATTERN.test(data.created) || Number.isNaN(Date.parse(data.created))) {
    faults.push("`created` is not an ISO 8601 timestamp with an offset");
  } else if (data.created.slice(0, 7) !== `${where.year}-${where.month}`) {
    faults.push(`\`created\` is ${data.created.slice(0, 7)} but the file sits under ${where.year}/${where.month}`);
  }

  validateSource(data.source, faults);

  const relations = kind === "entry" ? RELATIONS : [];
  for (const relation of relations) {
    const ids = data[relation];
    if (ids === undefined) continue;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && ULID_PATTERN.test(id))) {
      faults.push(`\`${relation}\` must be a list of valid ULIDs`);
    }
  }
  if (kind === "session") {
    for (const relation of RELATIONS) if (data[relation] !== undefined) faults.push(`a session summary carries no \`${relation}\``);
    if (data.topic !== undefined) faults.push("a session summary carries no `topic`");
  }

  const keywords = data.keywords_es;
  if (keywords !== undefined && !(Array.isArray(keywords) && keywords.every((k) => typeof k === "string"))) {
    faults.push("`keywords_es` must be a list of words");
  }
  if (data.see !== undefined && !isNonEmptyString(data.see)) faults.push("`see` must be a path");

  if (body.trim() === "") faults.push("the body is empty");
  return faults;
}
