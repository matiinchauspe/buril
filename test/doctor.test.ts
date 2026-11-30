import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, tempDir } from "./support/cli";

const ID = "01JD8X4Q2M7R5T9WZ3B6C0HKNP";

function entryText(overrides: Record<string, string | null> = {}): string {
  const fields: Record<string, string | null> = {
    id: ID,
    type: "decision",
    title: "Reservation lowers stock",
    project: "pehuapack",
    topic: "stock",
    created: "2026-11-06T09:47:00-03:00",
    source: "{ agent: claude-code }",
    ...overrides,
  };
  const front = Object.entries(fields)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}: ${v}`);
  return `---\n${front.join("\n")}\n---\nBody.\n`;
}

describe("buril doctor on entries", () => {
  let home: string;
  let root: string;

  beforeEach(async () => {
    home = tempDir("home");
    root = tempDir("root");
    await runCli(["init", "--root", root], { home });
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  function put(relative: string, text: string): void {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }

  async function doctor() {
    return runCli(["doctor"], { home });
  }

  const GOOD = `pehuapack/entries/2026/11/${ID}-reservation-lowers-stock.md`;

  test("accepts a well-formed entry and ignores pages and the index", async () => {
    put(GOOD, entryText());
    put("pehuapack/stock.md", "a page, not an entry");
    put("index.md", "an index");
    const result = await doctor();
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("1 file(s)");
  });

  test("rejects a malformed ULID in the id and in the file name", async () => {
    put(GOOD, entryText({ id: "01JD8X4Q2M7R5T9WZ3B6C0HKNU" }));
    put(`pehuapack/entries/2026/11/NOT-A-ULID-x.md`, entryText());
    const result = await doctor();
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(`FAULT ${GOOD}: \`id\` is not a valid ULID`);
    expect(result.stdout).toContain("NOT-A-ULID-x.md: the file name does not start with a valid ULID");
  });

  test("rejects an id that differs from the file name", async () => {
    put(GOOD, entryText({ id: "01JD8X4Q2M7R5T9WZ3B6C0HKNQ" }));
    const result = await doctor();
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("`id` differs from the ULID in the file name");
  });

  test("rejects an unknown type, naming the allowed ones", async () => {
    put(GOOD, entryText({ type: "note" }));
    const result = await doctor();
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("`type` must be one of decision, bugfix");
  });

  test("rejects a project that disagrees with the path", async () => {
    put(GOOD, entryText({ project: "flavia" }));
    const result = await doctor();
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('`project` is "flavia" but the file sits under "pehuapack"');
  });

  test("rejects a created date that disagrees with the YYYY/MM folders", async () => {
    put(GOOD, entryText({ created: "2026-10-06T09:47:00-03:00" }));
    const result = await doctor();
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("`created` is 2026-10 but the file sits under 2026/11");
  });

  test("rejects missing required fields, a bad relation and no frontmatter", async () => {
    put(GOOD, entryText({ title: null, topic: null, source: null, corrects: "[not-an-id]" }));
    put(`pehuapack/entries/2026/11/01JD8X4Q2M7R5T9WZ3B6C0HKNQ-plain.md`, "just text\n");
    const result = await doctor();
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("`title` is missing");
    expect(result.stdout).toContain("`topic` is missing");
    expect(result.stdout).toContain("`source` must be a mapping");
    expect(result.stdout).toContain("`corrects` must be a list of valid ULIDs");
    expect(result.stdout).toContain("no frontmatter");
  });

  test("rejects a session summary that carries a type", async () => {
    const session = `pehuapack/sessions/2026/11/${ID}.md`;
    put(session, entryText({ topic: null }));
    const result = await doctor();
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("a session summary carries no `type`");
  });

  test("rejects a relation naming an id that is no entry, and accepts one naming an entry", async () => {
    const OTHER = "01JD8X4Q2M7R5T9WZ3B6C0HKNQ";
    const MISSING = "01JD8X4Q2M7R5T9WZ3B6C0HKNR";
    put(GOOD, entryText());
    put(
      `pehuapack/entries/2026/11/${OTHER}-later.md`,
      entryText({ id: OTHER, supersedes: `[${ID}]`, corrects: `[${MISSING}]` }),
    );
    const result = await doctor();
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(`\`corrects\` names ${MISSING}, which is not an entry`);
    expect(result.stdout).not.toContain(`names ${ID}`);
  });
});
