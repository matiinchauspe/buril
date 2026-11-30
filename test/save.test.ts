import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "../src/entry";
import { ENTRY_TYPES } from "../src/format";
import { mintUlid, ULID_PATTERN } from "../src/ulid";
import { initWithoutModel, runCli, tempDir } from "./support/cli";

const BASE = ["save", "--project", "pehuapack", "--topic", "stock", "--agent", "claude-code"];

describe("buril save", () => {
  let home: string;
  let root: string;

  beforeEach(async () => {
    home = tempDir("home");
    root = tempDir("root");
    await initWithoutModel(home, root);
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  test("writes the entry at the date path with the frontmatter the format fixes", async () => {
    const older = await runCli([...BASE, "--type", "decision", "--title", "Older"], { home, stdin: "Older.\n" });
    const olderId = path.basename(older.stdout.trim()).slice(0, 26);
    const saved = await runCli(
      [
        ...BASE,
        "--type", "decision",
        "--title", "Reservation lowers stock",
        "--model", "claude-sonnet-5-5",
        "--session-id", "3e6c0042",
        "--keywords-es", "stock,reserva,apartado",
        "--see", "docs/adr/0007-liberar-reserva.md",
        "--extends", olderId,
      ],
      { home, stdin: "The reservation movement lowers stock.\n" },
    );
    expect(saved.exitCode).toBe(0);

    const file = saved.stdout.trim();
    const relative = path.relative(root, file).split(path.sep);
    const [project, folder, year, month, name] = relative;
    expect(project).toBe("pehuapack");
    expect(folder).toBe("entries");
    expect(year).toMatch(/^\d{4}$/);
    expect(month).toMatch(/^\d{2}$/);
    expect(name).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}-reservation-lowers-stock\.md$/);

    const parsed = parseFrontmatter(readFileSync(file, "utf8"));
    if (typeof parsed === "string") throw new Error(parsed);
    const { data, body } = parsed;
    expect(ULID_PATTERN.test(String(data.id))).toBe(true);
    expect(`${String(data.id)}-reservation-lowers-stock.md`).toBe(String(name));
    expect(data.type).toBe("decision");
    expect(data.title).toBe("Reservation lowers stock");
    expect(data.project).toBe("pehuapack");
    expect(data.topic).toBe("stock");
    expect(String(data.created).slice(0, 7)).toBe(`${year}-${month}`);
    expect(data.source).toEqual({ agent: "claude-code", model: "claude-sonnet-5-5", session: "3e6c0042" });
    expect(data.keywords_es).toEqual(["stock", "reserva", "apartado"]);
    expect(data.see).toBe("docs/adr/0007-liberar-reserva.md");
    expect(data.extends).toEqual([olderId]);
    expect(body.trim()).toBe("The reservation movement lowers stock.");

    expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
  });

  const saveOlder = async (title: string) =>
    path.basename((await runCli([...BASE, "--type", "decision", "--title", title], { home, stdin: `${title}.\n` })).stdout.trim()).slice(0, 26);

  const handWrite = (id: string) => {
    const file = path.join(root, "pehuapack", "entries", "2026", "11", `${id}-hand-written.md`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `---\nid: ${id}\ntitle: Hand written\n---\nbody\n`);
  };

  test.each(["supersedes", "retracts", "extends", "corrects"])(
    "--%s takes a unique prefix and writes the full id",
    async (relation) => {
      const older = await saveOlder("Older");
      handWrite(mintUlid(Date.UTC(2020, 0, 1)));
      const saved = await runCli([...BASE, "--type", "decision", "--title", "Newer", `--${relation}`, older.slice(0, 8)], {
        home,
        stdin: "Newer.\n",
      });
      expect(saved.stderr).toBe("");
      expect(saved.exitCode).toBe(0);
      const parsed = parseFrontmatter(readFileSync(saved.stdout.trim(), "utf8"));
      if (typeof parsed === "string") throw new Error(parsed);
      expect(parsed.data[relation]).toEqual([older]);
    },
  );

  test("an ambiguous prefix is refused naming every match, and nothing is written", async () => {
    const second = Math.floor(Date.UTC(2026, 10, 30, 12) / 1024) * 1024;
    const a = mintUlid(second, new Uint8Array(10).fill(1));
    const b = mintUlid(second + 300, new Uint8Array(10).fill(2));
    handWrite(a);
    handWrite(b);
    const saved = await runCli([...BASE, "--type", "decision", "--title", "Newer", "--corrects", a.slice(0, 8)], {
      home,
      stdin: "Newer.\n",
    });
    expect(saved.exitCode).toBe(1);
    expect(saved.stderr).toContain("--corrects");
    expect(saved.stderr).toContain(a);
    expect(saved.stderr).toContain(b);
    expect(readdirSync(path.join(root, "pehuapack", "entries", "2026", "11"))).toHaveLength(2);
  });

  test("an unknown prefix, or a full id that is no entry, is refused", async () => {
    await saveOlder("Older");
    const session = await runCli(["save", "--summary", "--project", "pehuapack", "--title", "S", "--agent", "a", "--body", "s"], { home });
    const sessionId = path.basename(session.stdout.trim()).slice(0, 26);
    for (const target of ["7ZZZZZZZ", sessionId]) {
      const saved = await runCli([...BASE, "--type", "decision", "--title", "Newer", "--extends", target], { home, stdin: "x\n" });
      expect(saved.exitCode).toBe(1);
      expect(saved.stderr).toContain(`--extends ${target} names no entry`);
    }
  });

  test("accepts every type of the closed enum, and doctor passes on each", async () => {
    for (const type of ENTRY_TYPES) {
      const saved = await runCli([...BASE, "--type", type, "--title", `A ${type}`, "--body", "text"], { home });
      expect(saved.exitCode).toBe(0);
    }
    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(0);
    expect(doctor.stdout).toContain(`${ENTRY_TYPES.length} file(s)`);
  });

  test("a title with YAML-significant characters round-trips and still passes doctor", async () => {
    const title = "Stock: reserva, venta #1 \"saldo\"";
    const saved = await runCli([...BASE, "--type", "bugfix", "--title", title, "--body", "text"], { home });
    expect(saved.exitCode).toBe(0);
    const parsed = parseFrontmatter(readFileSync(saved.stdout.trim(), "utf8"));
    if (typeof parsed === "string") throw new Error(parsed);
    expect(parsed.data.title).toBe(title);
    expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
  });

  test("refuses an unknown type and writes nothing", async () => {
    const saved = await runCli([...BASE, "--type", "note", "--title", "x", "--body", "text"], { home });
    expect(saved.exitCode).toBe(1);
    expect(saved.stderr).toContain("--type must be one of");
    expect(readdirSync(root)).toEqual([]);
  });

  test("refuses an empty body and a project that is not a plain name", async () => {
    const empty = await runCli([...BASE, "--type", "bugfix", "--title", "x"], { home });
    expect(empty.exitCode).toBe(1);
    expect(empty.stderr).toContain("body is empty");

    const odd = await runCli(
      ["save", "--project", "../escape", "--topic", "stock", "--agent", "a", "--type", "bugfix", "--title", "x", "--body", "t"],
      { home },
    );
    expect(odd.exitCode).toBe(1);
    expect(readdirSync(root)).toEqual([]);
  });

  test("without a config, save says to run init", async () => {
    const bare = tempDir("bare");
    const saved = await runCli([...BASE, "--type", "bugfix", "--title", "x", "--body", "t"], { home: bare });
    rmSync(bare, { recursive: true, force: true });
    expect(saved.exitCode).toBe(1);
    expect(saved.stderr).toContain("buril init");
  });

  test("a session summary goes to sessions/<YYYY>/<MM>/<ULID>.md with no type, and doctor passes", async () => {
    const saved = await runCli(
      ["save", "--summary", "--project", "pehuapack", "--title", "Worked on stock", "--agent", "claude-code", "--body", "Did things."],
      { home },
    );
    expect(saved.exitCode).toBe(0);
    const relative = path.relative(root, saved.stdout.trim()).split(path.sep);
    expect(relative[1]).toBe("sessions");
    expect(relative[4]).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}\.md$/);
    const parsed = parseFrontmatter(readFileSync(saved.stdout.trim(), "utf8"));
    if (typeof parsed === "string") throw new Error(parsed);
    expect(parsed.data.type).toBeUndefined();
    expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
  });
});
