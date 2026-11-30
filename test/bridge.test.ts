import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mintUlid } from "../src/ulid";
import { runCli, tempDir } from "./support/cli";

const FRONT = (id: string, extra = "") =>
  `---\nid: ${id}\ntype: discovery\ntitle: T ${id.slice(-4)}\nproject: pehuapack\ntopic: stock\ncreated: YEAR-MONTH-15T10:00:00-03:00\nsource: { agent: human }\n${extra}---\nA body.\n`;

describe("the consolidator fills a missing Spanish bridge", () => {
  let home: string;
  let root: string;
  let work: string;

  function stub(envelope = false): void {
    const script = path.join(work, "stub.sh");
    const answer = `printf 'Page text.\\n\\n<!-- keywords_es -->\\n'; for id in $ids; do printf '%s: stock, reserva, "venta"\\n' "$id"; done; printf '01ZZZZZZZZZZZZZZZZZZZZZZZZ: ajeno\\n'`;
    const body = envelope
      ? `out=$( { ${answer}; } | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g' | awk '{printf "%s\\\\n", $0}'); printf '{"is_error":false,"result":"%s"}' "$out"`
      : answer;
    writeFileSync(script, `#!/bin/sh\nids=$(sed -n 's/^Ids: //p' | tr -d ',')\n${body}\n`);
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
  }

  function put(id: string, extra = ""): string {
    const now = new Date();
    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const dir = path.join(root, "pehuapack", "entries", year, month);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}-by-hand.md`);
    writeFileSync(file, FRONT(id, extra).replace("YEAR", year).replace("MONTH", month));
    return file;
  }

  beforeEach(async () => {
    home = tempDir("home");
    root = tempDir("root");
    work = tempDir("work");
    await runCli(["init", "--root", root], { home });
  });

  afterEach(() => {
    for (const dir of [home, root, work]) rmSync(dir, { recursive: true, force: true });
  });

  for (const envelope of [false, true]) {
    test(`an entry without keywords_es gains one and nothing else changes (${envelope ? "json envelope" : "plain stdout"})`, async () => {
      stub(envelope);
      const id = mintUlid();
      const file = put(id);
      const before = readFileSync(file, "utf8");

      const run = await runCli(["consolidate", "--pending"], { home });
      expect(run.exitCode).toBe(0);

      const after = readFileSync(file, "utf8");
      expect(after).toBe(before.replace("source: { agent: human }\n", "source: { agent: human }\nkeywords_es: [stock, reserva, venta]\n"));
      expect(readFileSync(path.join(root, "pehuapack", "stock.md"), "utf8")).not.toContain("keywords_es");
      expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
    });
  }

  test("an entry that already has keywords_es is never rewritten, and an id the prompt did not list gets nothing", async () => {
    stub();
    const kept = mintUlid();
    const keptFile = put(kept, "keywords_es: [mio]\n");
    const missing = mintUlid();
    const missingFile = put(missing);
    const before = readFileSync(keptFile, "utf8");

    await runCli(["consolidate", "--pending"], { home });

    expect(readFileSync(keptFile, "utf8")).toBe(before);
    expect(readFileSync(missingFile, "utf8")).toContain("keywords_es: [stock, reserva, venta]");
  });

  test("a model that appends no bridge leaves the entries as they were", async () => {
    const script = path.join(work, "plain.sh");
    writeFileSync(script, "#!/bin/sh\ncat >/dev/null\nprintf 'Page text.\\n'\n");
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
    const file = put(mintUlid());
    const before = readFileSync(file, "utf8");

    expect((await runCli(["consolidate", "--pending"], { home })).exitCode).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readFileSync(path.join(root, "pehuapack", "stock.md"), "utf8")).toContain("Page text.");
  });
});
