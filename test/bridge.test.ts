import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "../src/entry";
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

  function stubWords(line: string): void {
    const script = path.join(work, "words.sh");
    writeFileSync(
      script,
      `#!/bin/sh\nids=$(sed -n 's/^Ids: //p' | tr -d ',')\nprintf 'Page text.\\n\\n<!-- keywords_es -->\\n'; for id in $ids; do printf '%s: %s\\n' "$id" '${line}'; done\n`,
    );
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
  }

  test("bridge words YAML would read as another type are filled as the strings they were", async () => {
    stubWords("2026, true, ~, null, - x, a: b, 1e3");
    const file = put(mintUlid());

    expect((await runCli(["consolidate", "--pending"], { home })).exitCode).toBe(0);

    const parsed = parseFrontmatter(readFileSync(file, "utf8"));
    if (typeof parsed === "string") throw new Error(parsed);
    expect(parsed.data.keywords_es).toEqual(["2026", "true", "~", "null", "- x", "a b", "1e3"]);
    expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
  });

  test("a filled entry stays in its topic's sources, and leaves the prompt once the page holds it", async () => {
    const script = path.join(work, "capture.sh");
    const seen = path.join(work, "prompt.txt");
    writeFileSync(
      script,
      `#!/bin/sh\ntee '${seen}' > /tmp/buril-capture-in.$$ \nids=$(sed -n 's/^Ids: //p' '${seen}' | tr -d ',')\nrm -f /tmp/buril-capture-in.$$\nprintf 'Page text.\\n\\n<!-- keywords_es -->\\n'; for id in $ids; do printf '%s: 2026, true\\n' "$id"; done\n`,
    );
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
    const first = mintUlid();
    put(first);
    await runCli(["consolidate", "--pending"], { home });
    const second = mintUlid();
    put(second);

    await runCli(["consolidate", "--pending"], { home });

    expect(readFileSync(seen, "utf8")).not.toContain(first);
    const page = readFileSync(path.join(root, "pehuapack", "stock.md"), "utf8");
    expect(page).toMatch(new RegExp(`sources:[\\s\\S]*${first}[\\s\\S]*${second}`));
  });

  test("a fill whose result would not validate leaves the entry byte-identical", async () => {
    const file = put(mintUlid());
    const script = path.join(work, "breaks.sh");
    // The entry was valid at the scan; the model call lands after something broke it.
    writeFileSync(
      script,
      `#!/bin/sh\nids=$(sed -n 's/^Ids: //p' | tr -d ',')\nsed 's/^type: discovery/type: bogus/' '${file}' > '${file}.tmp' && mv '${file}.tmp' '${file}'\nprintf 'Page text.\\n\\n<!-- keywords_es -->\\n'; for id in $ids; do printf '%s: stock\\n' "$id"; done\n`,
    );
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);

    await runCli(["consolidate", "--pending"], { home });

    expect(readFileSync(file, "utf8")).not.toContain("keywords_es");
    expect(readFileSync(file, "utf8")).toContain("type: bogus");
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
  function stubCounting(skipFirstCall: boolean): void {
    const script = path.join(work, "counting.sh");
    const calls = path.join(work, "calls.txt");
    writeFileSync(
      script,
      `#!/bin/sh\nids=$(sed -n 's/^Ids: //p' | tr -d ',')\necho run >> '${calls}'\nprintf 'Page text.\\n\\n<!-- keywords_es -->\\n'\nn=$(wc -l < '${calls}')\nif [ ${skipFirstCall ? 1 : 0} = 1 ] && [ "$n" -le 1 ]; then exit 0; fi\nfor id in $ids; do printf '%s: stock\\n' "$id"; done\n`,
    );
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
  }

  const modelCalls = (): number => {
    try {
      return readFileSync(path.join(work, "calls.txt"), "utf8").trim().split("\n").length;
    } catch {
      return 0;
    }
  };

  test("an entry the model returned no words for is filled by the next sweep", async () => {
    stubCounting(true);
    const file = put(mintUlid());

    await runCli(["consolidate", "--pending"], { home });
    expect(readFileSync(file, "utf8")).not.toContain("keywords_es");

    await runCli(["consolidate", "--pending"], { home });
    expect(readFileSync(file, "utf8")).toContain("keywords_es: [stock]");
    expect(modelCalls()).toBe(2);
  });

  test("a topic with every bridge filled and nothing pending costs no model call on a sweep", async () => {
    stubCounting(false);
    put(mintUlid());
    await runCli(["consolidate", "--pending"], { home });
    expect(modelCalls()).toBe(1);

    const sweep = await runCli(["consolidate", "--pending"], { home });

    expect(sweep.exitCode).toBe(0);
    expect(modelCalls()).toBe(1);
  });

  test("a sweep stops asking for an entry the model keeps skipping, and names it", async () => {
    const script = path.join(work, "never.sh");
    const calls = path.join(work, "calls.txt");
    writeFileSync(script, `#!/bin/sh\ncat >/dev/null\necho run >> '${calls}'\nprintf 'Page text.\\n'\n`);
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
    const id = mintUlid();
    put(id);

    const outputs: string[] = [];
    for (let i = 0; i < 5; i++) outputs.push((await runCli(["consolidate", "--pending"], { home })).stdout);

    expect(modelCalls()).toBe(3);
    expect(outputs.filter((o) => o.includes(id))).toHaveLength(1);
    expect(outputs[2]).toContain(`no bridge for ${id}`);
  });

  test("a sweep that misses a bridge leaves only Markdown in the root and counts the miss under BURIL_HOME", async () => {
    const script = path.join(work, "never.sh");
    writeFileSync(script, "#!/bin/sh\ncat >/dev/null\nprintf 'Page text.\\n'\n");
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
    const id = mintUlid();
    put(id);

    expect((await runCli(["consolidate", "--pending"], { home })).exitCode).toBe(0);

    const everything = (dir: string): string[] =>
      readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name));
    expect(everything(root).filter((f) => !f.endsWith(".md"))).toEqual([]);
    expect(everything(home).filter((f) => readFileSync(f, "utf8").includes(id))).toHaveLength(1);
  });
});
