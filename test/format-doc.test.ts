import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ENTRY_TYPES, ULID_RECIPE } from "../src/format";
import { ULID_PATTERN } from "../src/ulid";
import { runCli, tempDir } from "./support/cli";

const DOC = path.join(import.meta.dir, "..", "docs", "entry-format.md");

describe("the entry format document", () => {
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

  test("docs/entry-format.md is exactly what `buril format` prints", async () => {
    const printed = await runCli(["format"], { home });
    expect(printed.exitCode).toBe(0);
    expect(readFileSync(DOC, "utf8")).toBe(printed.stdout);
  });

  test("the document names every type the validator accepts", () => {
    const doc = readFileSync(DOC, "utf8");
    for (const type of ENTRY_TYPES) expect(doc).toContain(type);
  });

  test("the document describes the short id search prints and save takes", () => {
    const doc = readFileSync(DOC, "utf8");
    expect(doc).toContain("shortest prefix that no other id under the root shares, 8 characters at");
    expect(doc).toContain("takes that prefix and writes the full id");
    expect(doc).not.toContain("6-8 characters");
  });

  test("an entry written by hand from the document's example passes doctor", async () => {
    const doc = readFileSync(DOC, "utf8");
    const example = /```markdown\n([\s\S]*?)```/.exec(doc)?.[1];
    if (!example) throw new Error("the document has no example entry");
    const id = /^id: (\S+)$/m.exec(example)?.[1];
    const file = path.join(root, "pehuapack", "entries", "2026", "11", `${id}-reservation-lowers-stock-sale-is-delta-zero.md`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, example);

    const doctor = await runCli(["doctor"], { home });
    expect(doctor.stdout).toContain("ok");
    expect(doctor.exitCode).toBe(0);
  });

  test("the one-line ULID recipe mints an id the validator accepts", async () => {
    const proc = Bun.spawn(["sh", "-c", ULID_RECIPE], { stdout: "pipe", stderr: "pipe" });
    const out = (await new Response(proc.stdout).text()).trim();
    expect(await proc.exited).toBe(0);
    expect(ULID_PATTERN.test(out)).toBe(true);
  });
});
