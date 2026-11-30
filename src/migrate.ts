import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "./config";
import { validateFile } from "./entry";
import { ENTRY_TYPES } from "./format";
import { render, slugify, type SaveInput } from "./save";
import { mintUlid } from "./ulid";

export interface Dropped {
  source: string;
  reason: string;
}

export interface Tally {
  read: number;
  entries: number;
  sessions: number;
  existing: number;
  dropped: Dropped[];
  faults: string[];
}

export type MigrateResult = { tally: Tally } | { fault: string };

const TYPE_MAP: Record<string, string> = {
  learning: "discovery",
  feedback: "preference",
  feature: "decision",
  project: "discovery",
};

/** A page with one of these names would overwrite the project index or collide with a folder. */
const RESERVED_TOPICS = new Set(["index", "entries", "sessions"]);

function plain(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").replace(/-+$/, "");
}

/** One page per full key would be ~1,600 pages, each a model call; the first segment groups them into ~280. */
export function topicOf(key: string | null): string {
  const first = plain((key ?? "").split("/")[0] ?? "");
  if (first === "") return "general";
  return RESERVED_TOPICS.has(first) ? `${first}-notes` : first;
}

/** The random half comes from the source identity, so migrating the same source twice names the same files. */
function derivedUlid(ms: number, seed: string): string {
  return mintUlid(ms, new Bun.CryptoHasher("sha256").update(seed).digest().subarray(0, 10));
}

function emptyTally(): Tally {
  return { read: 0, entries: 0, sessions: 0, existing: 0, dropped: [], faults: [] };
}

interface Place {
  input: SaveInput;
  ms: number;
  seed: string;
  label: string;
}

function place(root: string, tally: Tally, { input, ms, seed, label }: Place): void {
  const id = derivedUlid(ms, seed);
  const created = new Date(ms).toISOString().slice(0, 19) + "Z";
  const folder = input.session ? "sessions" : "entries";
  const name = input.session ? `${id}.md` : `${id}-${slugify(input.title)}.md`;
  const relative = path.join(input.project, folder, created.slice(0, 4), created.slice(5, 7), name);
  const text = render(input, id, created);

  const faults = validateFile(relative, text);
  if (faults.length) {
    tally.dropped.push({ source: label, reason: `would be malformed: ${faults.join("; ")}` });
    return;
  }
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  let fresh = true;
  try {
    writeFileSync(file, text, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    fresh = false;
  }
  // Counted from what the disk holds, so a file someone else left at this name is a fault, not a migrated entry.
  if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
    tally.faults.push(`${label}: ${relative} conflicts with a file of different content`);
  } else if (!fresh) tally.existing++;
  else if (input.session) tally.sessions++;
  else tally.entries++;
}

interface Observation {
  id: number;
  type: string;
  title: string;
  content: string;
  project: string | null;
  topic_key: string | null;
  session_id: string;
  created_at: string;
  deleted_at: string | null;
}

/**
 * Engram runs in WAL mode, so even a read-only connection touches the `-shm` beside the file:
 * the database is opened as a copy, never in place.
 */
function readObservations(dbFile: string): Observation[] | string {
  if (!existsSync(dbFile)) return `no engram database at ${dbFile}`;
  const scratch = mkdtempSync(path.join(tmpdir(), "buril-engram-"));
  try {
    const copy = path.join(scratch, "engram.db");
    for (const suffix of ["", "-wal", "-shm"]) if (existsSync(dbFile + suffix)) copyFileSync(dbFile + suffix, copy + suffix);
    const db = new Database(copy, { readonly: true });
    try {
      return db
        .query("SELECT id, type, title, content, project, topic_key, session_id, created_at, deleted_at FROM observations ORDER BY id")
        .all() as Observation[];
    } finally {
      db.close();
    }
  } catch (error) {
    return `cannot read ${dbFile} as an engram database: ${(error as Error).message}`;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Every observation lands as an entry or a session file, or is named in `dropped`; `reconcile` must
 * balance `read` against that sum, with no faults. `manual` has no mapping: the only ones are
 * empty-title, which the blank-title rule drops; a titled one would be named in `dropped`, not guessed.
 */
export function migrateEngram(home: string, dbFile: string): MigrateResult {
  const config = loadConfig(home);
  if ("fault" in config) return { fault: config.fault };
  const rows = readObservations(dbFile);
  if (typeof rows === "string") return { fault: rows };

  const tally = emptyTally();
  for (const row of rows) {
    tally.read++;
    const label = `engram #${row.id} (${row.type})`;
    const drop = (reason: string) => tally.dropped.push({ source: label, reason });
    const project = plain(row.project ?? "");
    const title = row.title.trim();
    const isSession = row.type === "session_summary";
    const type = TYPE_MAP[row.type] ?? row.type;

    if (row.deleted_at) drop("deleted in engram");
    else if (title === "") drop("empty title");
    else if (row.content.trim() === "") drop("empty body");
    else if (project === "") drop("no project");
    else if (!isSession && !(ENTRY_TYPES as readonly string[]).includes(type)) drop(`no mapping for type "${row.type}"`);
    else {
      place(config.root, tally, {
        input: {
          session: isSession,
          type,
          title,
          project,
          topic: topicOf(row.topic_key),
          body: row.content,
          agent: "engram",
          model: "unknown",
          sessionId: row.session_id,
          relations: {},
          keywordsEs: [],
        },
        ms: Date.parse(`${row.created_at.replace(" ", "T")}Z`),
        seed: `engram:${row.id}`,
        label,
      });
    }
  }
  return { tally };
}

const WIKI_HEADING = /^## (.*)$/;
const BRACKETED = /^\[(\d{4}-\d{2}-\d{2})\] (?:([^|]+?) \| )?(.+)$/;
const PLAIN = /^(\d{4}-\d{2}-\d{2})(?:,| [—–-]) (.+)$/;

function parseHeading(text: string): { date: string | null; topic: string; title: string } {
  const bracketed = BRACKETED.exec(text);
  if (bracketed) return { date: bracketed[1]!, topic: bracketed[2] ?? "", title: bracketed[3]! };
  const dated = PLAIN.exec(text);
  if (dated) return { date: dated[1]!, topic: "", title: dated[2]! };
  return { date: null, topic: "", title: text };
}

/**
 * A heading with no date takes the previous section's: the file is chronological. A date has no
 * clock time, so same-day entries sit a second apart to keep file order.
 */
export function migrateWiki(home: string, wikiDir: string, project: string): MigrateResult {
  const config = loadConfig(home);
  if ("fault" in config) return { fault: config.fault };
  const file = path.join(wikiDir, "raw.md");
  if (!existsSync(file)) return { fault: `no raw.md in ${wikiDir}` };
  const projectName = plain(project);
  if (projectName === "") return { fault: `"${project}" is not a usable project name` };

  const sections: { line: number; text: string; date: string | null; topic: string; title: string; body: string[] }[] = [];
  const tally = emptyTally();
  const preface: string[] = [];
  const lines = readFileSync(file, "utf8").split("\n");
  for (const [index, line] of lines.entries()) {
    const heading = WIKI_HEADING.exec(line);
    if (heading) sections.push({ line: index + 1, text: heading[1]!, ...parseHeading(heading[1]!), body: [] });
    else if (sections.length) sections[sections.length - 1]!.body.push(line);
    else preface.push(line);
  }
  if (preface.some((l) => l.trim() !== "" && !/^# /.test(l))) {
    tally.read++;
    tally.dropped.push({ source: `${projectName}/raw.md preface`, reason: "text before the first heading" });
  }

  const perDay = new Map<string, number>();
  let lastDate: string | null = null;
  for (const section of sections) {
    tally.read++;
    const label = `${projectName}/raw.md:${section.line} ## ${section.text}`;
    const date: string | null = section.date ?? lastDate;
    if (date === null) {
      tally.dropped.push({ source: label, reason: "no date in the heading or before it" });
      continue;
    }
    lastDate = date;
    const n = perDay.get(date) ?? 0;
    perDay.set(date, n + 1);
    const body = section.body.join("\n").trim();
    if (body === "") {
      tally.dropped.push({ source: label, reason: "empty body" });
      continue;
    }
    place(config.root, tally, {
      input: {
        session: false,
        type: "discovery",
        title: section.title.trim(),
        project: projectName,
        topic: topicOf(section.topic),
        body,
        agent: "wiki",
        model: "unknown",
        relations: {},
        keywordsEs: [],
      },
      ms: Date.parse(`${date}T12:00:00Z`) + n * 1000,
      seed: `wiki:${projectName}:${date}:${n}:${section.title}`,
      label,
    });
  }
  return { tally };
}

export function reconcile(source: string, tally: Tally): { text: string; balanced: boolean } {
  const out = tally.entries + tally.sessions + tally.existing + tally.dropped.length;
  const balanced = out === tally.read && tally.faults.length === 0;
  const lines = [
    `${source}: ${tally.read} in`,
    `  entries written   ${tally.entries}`,
    `  sessions written  ${tally.sessions}`,
    `  already present   ${tally.existing}`,
    `  dropped           ${tally.dropped.length}`,
    ...tally.dropped.map((d) => `    ${d.source}: ${d.reason}`),
    `  faults            ${tally.faults.length}`,
    ...tally.faults.map((f) => `    ${f}`),
    balanced ? `reconciled: ${tally.read} in = ${out} out` : `NOT RECONCILED: ${tally.read} in, ${out} out, ${tally.faults.length} fault(s)`,
  ];
  return { text: `${lines.join("\n")}\n`, balanced };
}
