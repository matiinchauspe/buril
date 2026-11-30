import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import { parseFrontmatter } from "./entry";
import { RELATIONS, type Relation } from "./format";
import { shortId } from "./ids";
import { indexPath } from "./paths";

export type HitKind = "entry" | "session" | "page";

export interface Hit {
  kind: HitKind;
  project: string;
  id: string;
  short: string;
  title: string;
  file: string;
  namedBy: { relation: Relation; by: string; short: string }[];
}

const STOPWORDS = new Set(
  `a al algo ante ahora aqui como con contra cual cuando de del desde donde el ella ellos en entre era es esa ese eso esta este esto fue ha han hay la las le les lo los me mi mas mucho muy ni no nos o para pero por porque que quien se si sin sobre su sus te tu un una uno unos unas y ya yo
a about after all also am an and any are as at be been but by can could did do does for from had has have he her his how i if in into is it its just may me more my no not of on or our she so some than that the their them then there these they this to up us was we were what when where which who will with would you your`.split(/\s+/),
);

/** Must match unicode61's fold in the index, so an accent never decides a hit. */
export function foldText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Plural suffix is cut because a prefix match only runs short-to-long: "reservas" must still reach "reserva". */
export function buildMatch(query: string): string | undefined {
  const terms = foldText(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t !== "" && !STOPWORDS.has(t))
    .map((t) => (t.length > 4 ? t.replace(/(?:es|s)$/, "") : t));
  if (terms.length === 0) return undefined;
  return [...new Set(terms)].map((t) => `"${t}"*`).join(" OR ");
}

interface Doc {
  kind: HitKind;
  project: string;
  id: string;
  title: string;
  keywords: string;
  body: string;
  names: { relation: Relation; target: string }[];
}

function readDoc(root: string, file: string): Doc {
  const [project = "", folder = ""] = path.relative(root, file).split(path.sep);
  const kind: HitKind = folder === "entries" ? "entry" : folder === "sessions" ? "session" : "page";
  const text = readFileSync(file, "utf8");
  // Lenient on purpose: `doctor` judges validity, search must still find a hand-written or broken file.
  const parsed = parseFrontmatter(text);
  const data = typeof parsed === "string" ? {} : parsed.data;
  const body = typeof parsed === "string" ? text : parsed.body;
  const base = path.basename(file, ".md");
  const keywords = Array.isArray(data.keywords_es) ? data.keywords_es.join(" ") : "";
  const id = typeof data.id === "string" ? data.id : kind === "page" ? base : (base.split("-")[0] ?? base);
  const title = typeof data.title === "string" ? data.title : (/^#\s+(.+)$/m.exec(body)?.[1] ?? base);
  const names =
    kind === "entry"
      ? RELATIONS.flatMap((relation) =>
          Array.isArray(data[relation])
            ? data[relation].filter((t): t is string => typeof t === "string").map((target) => ({ relation, target }))
            : [],
        )
      : [];
  return { kind, project, id, title, keywords, body, names };
}

function memoryFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith(".md")) out.push(full);
    }
  };
  for (const project of readdirSync(root)) {
    const projectDir = path.join(root, project);
    if (project.startsWith(".") || !statSync(projectDir).isDirectory()) continue;
    for (const name of readdirSync(projectDir)) {
      const full = path.join(projectDir, name);
      if (name === "entries" || name === "sessions") {
        if (statSync(full).isDirectory()) walk(full);
      } else if (name.endsWith(".md") && name !== "index.md" && statSync(full).isFile()) {
        out.push(full);
      }
    }
  }
  return out;
}

function openIndex(home: string): Database {
  mkdirSync(home, { recursive: true });
  const db = new Database(indexPath(home), { create: true });
  // Two windows searching at once both rescan; the second waits instead of failing.
  db.run("PRAGMA busy_timeout = 5000");
  db.run(`CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, mtime REAL NOT NULL, size INTEGER NOT NULL)`);
  db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(
    title, keywords, body, kind UNINDEXED, project UNINDEXED, doc_id UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2')`);
  const current = db.query("SELECT 1 FROM pragma_table_info('relations') WHERE name = 'relation'").get();
  // An index built before relations carried their name holds files that would never be re-read; the cache is regenerable.
  if (!current) {
    db.run("DROP TABLE IF EXISTS relations");
    db.run("DELETE FROM files");
    db.run("DELETE FROM docs");
  }
  db.run(
    "CREATE TABLE IF NOT EXISTS relations (file_id INTEGER NOT NULL, target TEXT NOT NULL, relation TEXT NOT NULL, by_id TEXT NOT NULL)",
  );
  db.run("CREATE INDEX IF NOT EXISTS relations_target ON relations (target)");
  return db;
}

function rescan(db: Database, root: string): void {
  const known = new Map<string, { id: number; mtime: number; size: number }>();
  for (const row of db.query("SELECT id, path, mtime, size FROM files").all() as {
    id: number;
    path: string;
    mtime: number;
    size: number;
  }[]) {
    known.set(row.path, row);
  }
  const seen = new Set<string>();
  const dropDoc = db.prepare("DELETE FROM docs WHERE rowid = ?");
  const dropFile = db.prepare("DELETE FROM files WHERE id = ?");
  const dropRelations = db.prepare("DELETE FROM relations WHERE file_id = ?");
  const putRelation = db.prepare("INSERT INTO relations (file_id, target, relation, by_id) VALUES (?, ?, ?, ?)");
  const putFile = db.prepare("INSERT OR REPLACE INTO files (id, path, mtime, size) VALUES (?, ?, ?, ?)");
  const putDoc = db.prepare(
    "INSERT INTO docs (rowid, title, keywords, body, kind, project, doc_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );

  db.transaction(() => {
    let next = (db.query("SELECT COALESCE(MAX(id), 0) AS n FROM files").get() as { n: number }).n;
    for (const file of memoryFiles(root)) {
      seen.add(file);
      const stat = statSync(file);
      const old = known.get(file);
      if (old && old.mtime === stat.mtimeMs && old.size === stat.size) continue;
      const doc = readDoc(root, file);
      if (old) {
        dropDoc.run(old.id);
        dropRelations.run(old.id);
      }
      const id = old?.id ?? ++next;
      putFile.run(id, file, stat.mtimeMs, stat.size);
      putDoc.run(id, doc.title, doc.keywords, doc.body, doc.kind, doc.project, doc.id);
      for (const { relation, target } of doc.names) putRelation.run(id, target, relation, doc.id);
    }
    for (const [file, old] of known) {
      if (seen.has(file)) continue;
      dropDoc.run(old.id);
      dropRelations.run(old.id);
      dropFile.run(old.id);
    }
  }).immediate();
}

export function runSearch(
  home: string,
  query: string,
  options: { project?: string; limit?: number } = {},
): Hit[] | { fault: string } {
  const config = loadConfig(home);
  if ("fault" in config) return config;
  const match = buildMatch(query);
  if (!match) return [];
  const db = openIndex(home);
  try {
    rescan(db, config.root);
    const rows = db
      .query(
        `SELECT docs.kind AS kind, docs.project AS project, docs.doc_id AS id, docs.title AS title, files.path AS file
         FROM docs JOIN files ON files.id = docs.rowid
         WHERE docs MATCH ?1 AND (?2 IS NULL OR docs.project = ?2)
         ORDER BY bm25(docs, 4.0, 4.0, 1.0)
         LIMIT ?3`,
      )
      .all(match, options.project ?? null, options.limit ?? 10) as Omit<Hit, "short" | "namedBy">[];
    const ids = (db.query("SELECT doc_id FROM docs WHERE kind != 'page'").all() as { doc_id: string }[]).map((r) => r.doc_id);
    const namers = db.query("SELECT relation, by_id AS by FROM relations WHERE target = ? ORDER BY by_id");
    return rows.map((row) => ({
      ...row,
      short: shortId(row.id, ids),
      namedBy: (namers.all(row.id) as Omit<Hit["namedBy"][number], "short">[]).map((n) => ({ ...n, short: shortId(n.by, ids) })),
    }));
  } finally {
    db.close();
  }
}
