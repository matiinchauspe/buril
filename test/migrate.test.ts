import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "../src/entry";
import { runCli, tempDir } from "./support/cli";

type Row = [type: string, title: string, content: string, project: string, topic: string | null, created: string];

const ROWS: Row[] = [
  ["decision", "Reservation lowers stock", "The reservation movement lowers stock.", "yunque", "pehuapack/stock", "2026-09-01 10:00:00"],
  ["learning", "A learning", "Body of a learning.", "reservee", null, "2026-09-01 10:00:00"],
  ["feedback", "Terse replies", "He wants short answers.", "reservee", "preference/tone", "2026-10-02 23:59:59"],
  ["feature", "A feature", "Body of a feature.", "reservee", "sdd/some-change/tasks", "2026-10-03 00:00:01"],
  ["project", "A project note", "Body of a project note.", "yunque", "index/oops", "2026-10-03 00:00:02"],
  ["manual", "", "", "minchauspe-dev", null, "2026-04-11 12:31:45"],
  ["manual", "", "Has a body but no title.", "minchauspe-dev", null, "2026-04-12 12:31:45"],
  ["session_summary", "Session summary: reservee", "## Goal\nFix the navbar.", "reservee", null, "2026-10-04 09:00:00"],
  ["session_summary", "Session summary: reservee", "", "reservee", null, "2026-10-04 09:01:00"],
  ["bugfix", "A bugfix with: a colon and \"quotes\"", "Body.", "reservee", "rudy/ticket-43", "2026-10-05 09:00:00"],
];

function engramDb(file: string, rows: Row[] = ROWS): void {
  const db = new Database(file);
  db.exec(`CREATE TABLE observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL,
    content TEXT NOT NULL, project TEXT, topic_key TEXT, created_at TEXT NOT NULL, deleted_at TEXT)`);
  const insert = db.prepare("INSERT INTO observations (session_id, type, title, content, project, topic_key, created_at) VALUES (?,?,?,?,?,?,?)");
  for (const [type, title, content, project, topic, created] of rows) insert.run("3e6c0042-aaaa", type, title, content, project, topic, created);
  db.close();
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".md"))
    .map((d) => path.relative(dir, path.join(d.parentPath, d.name)));
}

function front(root: string, relative: string): Record<string, unknown> {
  const parsed = parseFrontmatter(readFileSync(path.join(root, relative), "utf8"));
  if (typeof parsed === "string") throw new Error(parsed);
  return parsed.data;
}

describe("buril migrate", () => {
  let home: string;
  let root: string;
  let work: string;
  let db: string;

  beforeEach(async () => {
    home = tempDir("home");
    root = tempDir("root");
    work = tempDir("work");
    db = path.join(work, "engram.db");
    await runCli(["init", "--root", root], { home });
  });

  afterEach(() => {
    for (const dir of [home, root, work]) rmSync(dir, { recursive: true, force: true });
  });

  test("engram: types map, blank ones are dropped by name, sessions go to sessions/, every file passes doctor", async () => {
    engramDb(db);
    const run = await runCli(["migrate", "engram", "--db", db], { home });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("10 in");
    expect(run.stdout).toContain("entries written   6");
    expect(run.stdout).toContain("sessions written  1");
    expect(run.stdout).toContain("engram #6 (manual): empty title");
    expect(run.stdout).toContain("engram #7 (manual): empty title");
    expect(run.stdout).toContain("engram #9 (session_summary): empty body");
    expect(run.stdout).toContain("reconciled: 10 in = 10 out");

    const files = filesUnder(root);
    const entries = files.filter((f) => f.split(path.sep)[1] === "entries");
    const sessions = files.filter((f) => f.split(path.sep)[1] === "sessions");
    expect(entries).toHaveLength(6);
    expect(sessions).toHaveLength(1);

    const byTitle = new Map(entries.map((f) => [String(front(root, f).title), front(root, f)]));
    expect(byTitle.get("A learning")?.type).toBe("discovery");
    expect(byTitle.get("Terse replies")?.type).toBe("preference");
    expect(byTitle.get("A feature")?.type).toBe("decision");
    expect(byTitle.get("A project note")?.type).toBe("discovery");
    expect(byTitle.get("Reservation lowers stock")?.type).toBe("decision");
    for (const data of byTitle.values()) expect(data.source).toEqual({ agent: "engram", model: "unknown", session: "3e6c0042-aaaa" });
    expect(byTitle.get("A bugfix with: a colon and \"quotes\"")?.topic).toBe("rudy");

    const session = front(root, sessions[0]!);
    expect(session.type).toBeUndefined();
    expect(session.topic).toBeUndefined();
    expect(path.basename(sessions[0]!)).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}\.md$/);

    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(0);
    expect(doctor.stdout).toContain("7 file(s) checked");
  });

  test("engram: topic is the first path segment of the key, general without one, and never a reserved name", async () => {
    engramDb(db);
    await runCli(["migrate", "engram", "--db", db], { home });
    const topics = new Map(filesUnder(root).filter((f) => f.includes("entries")).map((f) => [String(front(root, f).title), front(root, f).topic]));
    expect(topics.get("Reservation lowers stock")).toBe("pehuapack");
    expect(topics.get("Terse replies")).toBe("preference");
    expect(topics.get("A feature")).toBe("sdd");
    expect(topics.get("A learning")).toBe("general");
    expect(topics.get("A project note")).toBe("index-notes");
  });

  test("engram: an observation keeps its UTC time, which also picks the YYYY/MM folder", async () => {
    engramDb(db);
    await runCli(["migrate", "engram", "--db", db], { home });
    const terse = filesUnder(root).find((f) => front(root, f).title === "Terse replies")!;
    expect(front(root, terse).created).toBe("2026-10-02T23:59:59Z");
    expect(terse.split(path.sep).slice(2, 4)).toEqual(["2026", "10"]);
  });

  test("engram: a second run adds nothing and says so", async () => {
    engramDb(db);
    await runCli(["migrate", "engram", "--db", db], { home });
    const before = filesUnder(root).sort();
    const again = await runCli(["migrate", "engram", "--db", db], { home });
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toContain("already present   7");
    expect(again.stdout).toContain("entries written   0");
    expect(filesUnder(root).sort()).toEqual(before);
  });

  test("engram: the source database is never modified", async () => {
    engramDb(db);
    const before = readFileSync(db);
    const run = await runCli(["migrate", "engram", "--db", db], { home });
    expect(run.exitCode).toBe(0);
    expect(Buffer.compare(readFileSync(db), before)).toBe(0);
    expect(readdirSync(work).sort()).toEqual(["engram.db"]);
  });

  test("engram: a missing database is one error line and writes nothing", async () => {
    const run = await runCli(["migrate", "engram", "--db", path.join(work, "nope.db")], { home });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("no engram database");
    expect(filesUnder(root)).toEqual([]);
  });

  describe("engram: refiling by key", () => {
    const at = "2026-10-01 10:00:00";
    const rows = (n: number, project: string, key: (i: number) => string | null): Row[] =>
      Array.from({ length: n }, (_, i) => ["decision", `${project} note ${i}`, "Body.", project, key(i), at] as Row);
    const placed = (): Map<string, { project: string; topic: unknown }> =>
      new Map(filesUnder(root).map((f) => [String(front(root, f).title), { project: f.split(path.sep)[0]!, topic: front(root, f).topic }]));

    test("a key naming another engram project files the note there; its second segment is the topic only at five notes", async () => {
      engramDb(db, [...rows(1, "yunque", () => "crisol/grill/q14-stack"), ...rows(1, "crisol", () => null)]);
      const run = await runCli(["migrate", "engram", "--db", db], { home });
      expect(run.exitCode).toBe(0);
      expect(placed().get("yunque note 0")).toEqual({ project: "crisol", topic: "crisol" });
      expect(run.stdout).toContain("crisol/grill: 1  yunque -> crisol");
      expect(run.stdout).toContain("reconciled: 2 in = 2 out");
      expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
    });

    test("refiled notes count with the project's own toward the split, so one key has one topic whoever saved it", async () => {
      engramDb(db, [
        ...rows(3, "yunque", (i) => `crisol/grill/a${i}`).map((r, i): Row => [r[0], `from yunque ${i}`, r[2], r[3], r[4], r[5]]),
        ...rows(2, "crisol", (i) => `crisol/grill/b${i}`),
        ["decision", "leaf", "Body.", "yunque", "crisol/q14", at],
      ]);
      await runCli(["migrate", "engram", "--db", db], { home });
      const out = placed();
      for (let i = 0; i < 3; i++) expect(out.get(`from yunque ${i}`)).toEqual({ project: "crisol", topic: "grill" });
      expect(out.get("crisol note 0")).toEqual({ project: "crisol", topic: "grill" });
      expect(out.get("leaf")).toEqual({ project: "crisol", topic: "crisol" });
    });

    test("only notes that become entries count toward the split: drops and session summaries do not", async () => {
      const key = (i: number) => `rudy/pagos/n${i}`;
      engramDb(db, [
        ...rows(4, "rudy", key),
        ["decision", "", "Body.", "rudy", "rudy/pagos/blank", at],
        ["session_summary", "Session summary", "Body.", "rudy", "rudy/pagos/session", at],
      ]);
      await runCli(["migrate", "engram", "--db", db], { home });
      expect(placed().get("rudy note 0")).toEqual({ project: "rudy", topic: "rudy" });
    });

    test("a project in no engram project refiles only when the command line names it", async () => {
      engramDb(db, rows(1, "yunque", () => "pehuapack/mvp-venta/stock"));
      await runCli(["migrate", "engram", "--db", db], { home });
      expect(placed().get("yunque note 0")).toEqual({ project: "yunque", topic: "pehuapack" });

      rmSync(path.join(root, "yunque"), { recursive: true, force: true });
      const run = await runCli(["migrate", "engram", "--db", db, "--known", "pehuapack"], { home });
      expect(placed().get("yunque note 0")).toEqual({ project: "pehuapack", topic: "pehuapack" });
      expect(run.stdout).toContain("pehuapack/mvp-venta: 1  yunque -> pehuapack");
    });

    test("under its own project a second segment becomes the topic at five notes, below that the project name", async () => {
      engramDb(db, [
        ...rows(5, "rudy", (i) => `rudy/rudy-mvp/n${i}`),
        ...Array.from({ length: 4 }, (_, i): Row => ["decision", `few ${i}`, "Body.", "rudy", `rudy/small/n${i}`, at]),
      ]);
      await runCli(["migrate", "engram", "--db", db], { home });
      const out = placed();
      expect(out.get("rudy note 0")).toEqual({ project: "rudy", topic: "rudy-mvp" });
      expect(out.get("few 0")).toEqual({ project: "rudy", topic: "rudy" });
    });

    test("a prefix named by --keep stays in its original project, by prefix or by whole project", async () => {
      engramDb(db, [
        ...rows(1, "yunque", () => "crisol/grill/q14"),
        ["decision", "other crisol", "Body.", "yunque", "crisol/build/x", at],
        ["decision", "tenaza one", "Body.", "yunque", "tenaza/x/y", at],
        ...rows(1, "crisol", () => null),
        ...rows(1, "tenaza", () => null),
      ]);
      const run = await runCli(["migrate", "engram", "--db", db, "--keep", "crisol/grill,tenaza"], { home });
      const out = placed();
      expect(out.get("yunque note 0")).toEqual({ project: "yunque", topic: "crisol" });
      expect(out.get("other crisol")).toEqual({ project: "crisol", topic: "crisol" });
      expect(out.get("tenaza one")).toEqual({ project: "yunque", topic: "tenaza" });
      expect(run.stdout).not.toContain("crisol/grill:");
    });

    describe("dry run and flags that cannot match", () => {
      const tree = (dir: string): string[] =>
        readdirSync(dir, { recursive: true, withFileTypes: true })
          .map((d) => path.join(d.parentPath, d.name) + (d.isFile() ? `\0${readFileSync(path.join(d.parentPath, d.name), "utf8")}` : ""))
          .sort();
      const flags = ["--known", "pehuapack", "--keep", "crisol/grill"];

      test("--dry-run prints what a real run prints and leaves the root and BURIL_HOME untouched", async () => {
        engramDb(db, [
          ...rows(2, "yunque", () => "crisol/grill/a"),
          ...rows(1, "yunque", () => "pehuapack/x/y"),
          ["decision", "", "Body.", "yunque", null, at],
          ...rows(1, "crisol", () => null),
        ]);
        const before = [tree(root), tree(home)];
        const dry = await runCli(["migrate", "engram", "--db", db, ...flags, "--dry-run"], { home });
        expect(dry.exitCode).toBe(0);
        expect([tree(root), tree(home)]).toEqual(before);
        const real = await runCli(["migrate", "engram", "--db", db, ...flags], { home });
        expect(dry.stdout).toBe(real.stdout);
        expect(dry.stderr).toContain("dry run: nothing written");
        expect(real.stderr).not.toContain("dry run");
        expect(real.stdout).toContain("reconciled:");
      });

      test("a dry run over entries already on disk reports them as present, and a conflicting file as a fault", async () => {
        engramDb(db, rows(2, "yunque", () => null));
        await runCli(["migrate", "engram", "--db", db], { home });
        const again = await runCli(["migrate", "engram", "--db", db, "--dry-run"], { home });
        expect(again.stdout).toContain("already present   2");
        const file = path.join(root, filesUnder(root)[0]!);
        writeFileSync(file, "changed");
        const conflict = await runCli(["migrate", "engram", "--db", db, "--dry-run"], { home });
        expect(conflict.exitCode).toBe(1);
        expect(conflict.stdout).toContain("conflicts with a file of different content");
        expect(readFileSync(file, "utf8")).toBe("changed");
      });

      test("--known with an invalid project name fails naming it, before the database is read", async () => {
        const run = await runCli(["migrate", "engram", "--db", path.join(work, "nope.db"), "--known", "Bad_Name"], { home });
        expect(run.exitCode).toBe(1);
        expect(run.stderr).toContain("Bad_Name");
        expect(run.stderr).not.toContain("no engram database");
      });

      test("--keep of three segments fails naming the prefix, before the database is read", async () => {
        const run = await runCli(["migrate", "engram", "--db", path.join(work, "nope.db"), "--keep", "a/b/c"], { home });
        expect(run.exitCode).toBe(1);
        expect(run.stderr).toContain("a/b/c");
        expect(run.stderr).toContain("more than two segments");
        expect(run.stderr).not.toContain("no engram database");
      });

      test("--keep with an empty segment before a third one fails on the empty segment", async () => {
        const run = await runCli(["migrate", "engram", "--db", path.join(work, "nope.db"), "--keep", "a//b/c"], { home });
        expect(run.exitCode).toBe(1);
        expect(run.stderr).toContain('"a//b/c"');
        expect(run.stderr).toContain("has an empty segment");
        expect(run.stderr).not.toContain("more than two segments");
      });

      test("--known that plain() would rewrite fails naming it, before the database is read", async () => {
        const run = await runCli(["migrate", "engram", "--db", path.join(work, "nope.db"), "--known", "pehuapack-"], { home });
        expect(run.exitCode).toBe(1);
        expect(run.stderr).toContain("pehuapack-");
        expect(run.stderr).toContain('compared as "pehuapack"');
        expect(run.stderr).not.toContain("no engram database");
      });

      test("--keep with an empty segment fails naming the entry, before the database is read", async () => {
        for (const entry of ["/crisol", "a//b"]) {
          const run = await runCli(["migrate", "engram", "--db", path.join(work, "nope.db"), "--keep", entry], { home });
          expect(run.exitCode).toBe(1);
          expect(run.stderr).toContain(`"${entry}"`);
          expect(run.stderr).toContain("has an empty segment");
          expect(run.stderr).not.toContain("more than two segments");
          expect(run.stderr).not.toContain("no engram database");
        }
      });

      test("--keep that plain() empties fails naming what it was compared as, not an empty segment", async () => {
        for (const entry of ["!!!", "a/-", "a/_"]) {
          const run = await runCli(["migrate", "engram", "--db", path.join(work, "nope.db"), "--keep", entry], { home });
          expect(run.exitCode).toBe(1);
          expect(run.stderr).toContain(`"${entry}"`);
          expect(run.stderr).toContain('compared as ""');
          expect(run.stderr).not.toContain("has an empty segment");
          expect(run.stderr).not.toContain("no engram database");
        }
      });

      test("--keep with trailing slashes is the same entry without them", async () => {
        engramDb(db, [...rows(1, "yunque", () => "crisol/grill/a"), ...rows(1, "crisol", () => null)]);
        for (const entry of ["crisol/grill/", "crisol/grill//"]) {
          const run = await runCli(["migrate", "engram", "--db", db, "--keep", entry], { home });
          expect(run.exitCode).toBe(0);
          expect(run.stdout).not.toContain("matched no observation");
          expect(run.stdout).not.toContain("crisol/grill:");
        }
      });

      test("two --keep entries that normalise alike warn once when they match nothing", async () => {
        engramDb(db, rows(1, "yunque", () => null));
        const run = await runCli(["migrate", "engram", "--db", db, "--keep", "crisol/grill,crisol/grill/"], { home });
        expect(run.exitCode).toBe(0);
        expect(run.stdout.split("warning: --keep crisol/grill matched no observation").length - 1).toBe(1);
      });

      test("a --known name repeated warns once when it matches nothing", async () => {
        engramDb(db, rows(1, "yunque", () => null));
        const run = await runCli(["migrate", "engram", "--db", db, "--known", "zzz,zzz"], { home });
        expect(run.exitCode).toBe(0);
        expect(run.stdout.split("warning: --known zzz matched no observation").length - 1).toBe(1);
      });

      test("a --keep or --known entry that matched nothing is warned about, a matching one is not", async () => {
        engramDb(db, [...rows(1, "yunque", () => "crisol/grill/a"), ...rows(1, "crisol", () => null)]);
        const run = await runCli(["migrate", "engram", "--db", db, "--known", "pehuapack,crisol", "--keep", "crisol/grill,nothing/here"], { home });
        expect(run.exitCode).toBe(0);
        expect(run.stdout).toContain("warning: --known pehuapack matched no observation");
        expect(run.stdout).toContain("warning: --keep nothing/here matched no observation");
        expect(run.stdout).not.toContain("--known crisol");
        expect(run.stdout).not.toContain("--keep crisol/grill");
      });
    });

    test("a keyless observation still lands in general, and the count reconciles", async () => {
      engramDb(db, [
        ["decision", "keyless", "Body.", "yunque", null, at],
        ["decision", "keyed", "Body.", "yunque", "crisol/a/b", at],
        ...rows(1, "crisol", () => null),
      ]);
      const run = await runCli(["migrate", "engram", "--db", db], { home });
      expect(placed().get("keyless")).toEqual({ project: "yunque", topic: "general" });
      expect(run.stdout).toContain("reconciled: 3 in = 3 out");
    });
  });

  describe("wiki", () => {
    const RAW = [
      "# raw",
      "",
      "## [2026-09-09] mvp-venta | CARTEL: the old record is not in this file",
      "",
      "# mvp-venta",
      "",
      "### a subsection that belongs to the body",
      "",
      "Text of the first digest.",
      "",
      "## [2026-11-06] stock | Five types of movement",
      "",
      "The reservation lowers stock.",
      "",
      "## [2026-11-06] stock | Sixth type",
      "",
      "A cancellation release.",
      "",
      "## [2026-11-07] checkout | An empty one",
      "",
    ].join("\n");

    function wiki(): string {
      const dir = path.join(work, "pehuapack");
      Bun.spawnSync(["mkdir", "-p", dir]);
      writeFileSync(path.join(dir, "raw.md"), RAW);
      return dir;
    }

    test("--dry-run, --known and --keep fail naming the flag and leave the root untouched", async () => {
      const dir = wiki();
      for (const extra of [["--dry-run"], ["--known", "a"], ["--keep", "a"]]) {
        const run = await runCli(["migrate", "wiki", "--dir", dir, "--project", "pehuapack", ...extra], { home });
        expect(run.exitCode).toBe(1);
        expect(run.stderr).toContain(`${extra[0]!} does not apply to migrate wiki`);
        expect(filesUnder(root)).toHaveLength(0);
      }
    });

    test("each dated heading is an entry, its subsections stay in the body, and doctor passes", async () => {
      const run = await runCli(["migrate", "wiki", "--dir", wiki(), "--project", "pehuapack"], { home });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("4 in");
      expect(run.stdout).toContain("entries written   3");
      expect(run.stdout).toContain("[2026-11-07] checkout | An empty one: empty body");
      expect(run.stdout).toContain("reconciled: 4 in = 4 out");

      const files = filesUnder(root);
      expect(files).toHaveLength(3);
      const first = files.find((f) => String(front(root, f).title).startsWith("CARTEL"))!;
      expect(front(root, first).topic).toBe("mvp-venta");
      expect(front(root, first).source).toEqual({ agent: "wiki", model: "unknown" });
      expect(readFileSync(path.join(root, first), "utf8")).toContain("### a subsection that belongs to the body");

      expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
    });

    test("two entries of one day keep file order in their ULIDs", async () => {
      await runCli(["migrate", "wiki", "--dir", wiki(), "--project", "pehuapack"], { home });
      const stock = filesUnder(root).filter((f) => front(root, f).topic === "stock").sort();
      expect(stock.map((f) => front(root, f).title)).toEqual(["Five types of movement", "Sixth type"]);
    });

    function rawIn(name: string, lines: string[]): string {
      const dir = path.join(work, name);
      Bun.spawnSync(["mkdir", "-p", dir]);
      writeFileSync(path.join(dir, "raw.md"), lines.join("\n"));
      return dir;
    }

    test("every ## heading is an entry or a named drop whatever its form, and none stays in another body", async () => {
      const dir = rawIn("mixed", [
        "# raw",
        "",
        "## [2026-11-01] stock | Bracketed with topic",
        "",
        "Body one.",
        "",
        "## 2026-11-23, comma form",
        "",
        "Body two.",
        "",
        "## 2026-11-24 — dash form: with a colon",
        "",
        "Body three.",
        "",
        "## [2026-11-25] bracketed without topic",
        "",
        "Body four.",
        "",
        "## No date at all",
        "",
        "Body five.",
        "",
        "## 2026-11-26 — empty one",
        "",
      ]);
      const run = await runCli(["migrate", "wiki", "--dir", dir, "--project", "mixed"], { home });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("6 in");
      expect(run.stdout).toContain("entries written   5");
      expect(run.stdout).toContain("mixed/raw.md:23 ## 2026-11-26 — empty one: empty body");
      expect(run.stdout).toContain("reconciled: 6 in = 6 out");

      const files = filesUnder(root);
      expect(files.map((f) => String(front(root, f).title)).sort()).toEqual(
        ["Bracketed with topic", "No date at all", "bracketed without topic", "comma form", "dash form: with a colon"].sort(),
      );
      for (const f of files) expect(readFileSync(path.join(root, f), "utf8")).not.toMatch(/^## /m);
      const undated = files.find((f) => front(root, f).title === "No date at all")!;
      expect(front(root, undated).created).toBe("2026-11-25T12:00:01Z");
      expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
    });

    test("a heading with no date and none before it is dropped by line number", async () => {
      const dir = rawIn("undated", ["# raw", "", "## Nothing dated yet", "", "Body.", "", "## [2026-11-01] stock | Dated", "", "Body."]);
      const run = await runCli(["migrate", "wiki", "--dir", dir, "--project", "undated"], { home });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("undated/raw.md:3 ## Nothing dated yet: no date in the heading or before it");
      expect(run.stdout).toContain("reconciled: 2 in = 2 out");
      expect(filesUnder(root)).toHaveLength(1);
    });

    test("a pre-existing file with different content is a fault, not already present", async () => {
      const dir = rawIn("clash", ["## [2026-11-01] stock | One", "", "Body one.", "", "## [2026-11-02] stock | Two", "", "Body two."]);
      await runCli(["migrate", "wiki", "--dir", dir, "--project", "clash"], { home });
      const files = filesUnder(root).sort();
      expect(files).toHaveLength(2);
      writeFileSync(path.join(root, files[0]!), "someone else wrote this\n");

      const again = await runCli(["migrate", "wiki", "--dir", dir, "--project", "clash"], { home });
      expect(again.exitCode).toBe(1);
      expect(again.stdout).toContain("already present   1");
      expect(again.stdout).toContain(`conflicts with a file of different content`);
      expect(again.stdout).toContain(files[0]!);
      expect(again.stdout).toContain("NOT RECONCILED");
      expect(readFileSync(path.join(root, files[0]!), "utf8")).toBe("someone else wrote this\n");
    });

    test("a folder with no raw.md is an error", async () => {
      const run = await runCli(["migrate", "wiki", "--dir", work, "--project", "pehuapack"], { home });
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain("no raw.md");
    });
  });

  test("consolidate --pending over the migrated set writes the pages and fills every bridge", async () => {
    engramDb(db);
    await runCli(["migrate", "engram", "--db", db], { home });

    const script = path.join(work, "stub.sh");
    writeFileSync(
      script,
      `#!/bin/sh\nids=$(sed -n 's/^Ids: //p' | tr -d ',')\nprintf 'Page text.\\n\\n<!-- keywords_es -->\\n'; for id in $ids; do printf '%s: memoria, nota\\n' "$id"; done\n`,
    );
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);

    const run = await runCli(["consolidate", "--pending"], { home });
    expect(run.exitCode).toBe(0);

    const entries = filesUnder(root).filter((f) => f.split(path.sep)[1] === "entries");
    for (const f of entries) expect(front(root, f).keywords_es).toEqual(["memoria", "nota"]);
    expect(readFileSync(path.join(root, "reservee", "index.md"), "utf8")).toContain("[general](general.md)");
    expect(readFileSync(path.join(root, "yunque", "pehuapack.md"), "utf8")).toContain("Page text.");
    expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
    expect(filesUnder(root).filter((f) => f.split(path.sep)[1] === "sessions")).toHaveLength(1);
  });
});
