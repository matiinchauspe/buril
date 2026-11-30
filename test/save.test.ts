import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "../src/entry";
import { ENTRY_TYPES } from "../src/format";
import { ULID_PATTERN } from "../src/ulid";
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
