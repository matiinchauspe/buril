import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mintUlid } from "../src/ulid";
import { runCli, tempDir } from "./support/cli";

setDefaultTimeout(60_000);

describe("consolidation works through a topic in batches of 20", () => {
  let home: string;
  let root: string;
  let work: string;

  function stubs(): void {
    for (const size of ["small", "large"]) {
      const script = path.join(work, `${size}.sh`);
      writeFileSync(
        script,
        [
          "#!/bin/sh",
          `dir='${work}/prompts'; mkdir -p "$dir"`,
          `n=$(ls "$dir" | grep -c txt)`,
          `cat > "$dir/$n.txt"`,
          `echo ${size} > "$dir/$n.size"`,
          `[ "$(cat '${work}/failat' 2>/dev/null)" = "$n" ] && { echo boom >&2; exit 1; }`,
          `printf 'Page says: carried state.\\n'`,
          `ids=$(sed -n 's/^Ids: //p' "$dir/$n.txt" | tr -d ',')`,
          `if [ -n "$ids" ]; then printf '\\n<!-- keywords_es -->\\n'; for id in $ids; do printf '%s: palabra\\n' "$id"; done; fi`,
          "",
        ].join("\n"),
      );
      chmodSync(script, 0o755);
    }
    writeFileSync(
      path.join(home, "config.toml"),
      `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = ${JSON.stringify(path.join(work, "small.sh"))}\nlarge = ${JSON.stringify(path.join(work, "large.sh"))}\n`,
    );
  }

  function put(id: string, extra = "", bridge = true): void {
    const now = new Date();
    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const dir = path.join(root, "pehuapack", "entries", year, month);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, `${id}-by-hand.md`),
      `---\nid: ${id}\ntype: discovery\ntitle: T ${id.slice(-4)}\nproject: pehuapack\ntopic: stock\ncreated: ${year}-${month}-15T10:00:00-03:00\nsource: { agent: human }\n${bridge ? "keywords_es: [stock]\n" : ""}${extra}---\nA body.\n`,
    );
  }

  /** Oldest first, a millisecond apart, so the ids sort in the order they are returned. */
  function putMany(count: number, bridge = true): string[] {
    const base = Date.now() - count * 10;
    return Array.from({ length: count }, (_, i) => {
      const id = mintUlid(base + i);
      put(id, "", bridge);
      return id;
    });
  }

  const prompts = (): string[] => {
    const dir = path.join(work, "prompts");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith(".txt"))
      .sort((a, b) => parseInt(a) - parseInt(b))
      .map((f) => readFileSync(path.join(dir, f), "utf8"));
  };

  const sizes = (): string[] =>
    readdirSync(path.join(work, "prompts"))
      .filter((f) => f.endsWith(".size"))
      .sort((a, b) => parseInt(a) - parseInt(b))
      .map((f) => readFileSync(path.join(work, "prompts", f), "utf8").trim());

  const sources = (): string[] => /^sources: \[(.*)\]$/m.exec(readFileSync(path.join(root, "pehuapack", "stock.md"), "utf8"))?.[1]?.split(", ") ?? [];
  const carried = (prompt: string): number => prompt.split("\n").filter((l) => l.startsWith("### ")).length;
  const consolidate = (): ReturnType<typeof runCli> => runCli(["consolidate", "--project", "pehuapack", "--topic", "stock"], { home });

  beforeEach(async () => {
    home = tempDir("home");
    root = tempDir("root");
    work = tempDir("work");
    await runCli(["init", "--root", root], { home });
    stubs();
  });

  afterEach(() => {
    for (const dir of [home, root, work]) rmSync(dir, { recursive: true, force: true });
  });

  test("103 entries with no page take 6 calls, oldest first, none carrying more than 20, in one run", async () => {
    const ids = putMany(103);

    const run = await consolidate();

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("pehuapack/stock: 103 entries consolidated");
    const sent = prompts();
    expect(sent).toHaveLength(6);
    sent.forEach((prompt, i) => {
      expect(carried(prompt)).toBe(i < 5 ? 20 : 3);
      for (const id of ids.slice(i * 20, i * 20 + 20)) expect(prompt).toContain(id);
      expect(prompt).not.toContain(ids[i * 20 + 20] ?? "none");
    });
    expect(sources()).toEqual(ids);
  });

  test("a failing third call keeps batches 1 and 2, and the next run starts at entry 41", async () => {
    const ids = putMany(103);
    writeFileSync(path.join(work, "failat"), "2");

    const failed = await consolidate();

    expect(failed.exitCode).toBe(1);
    expect(sources()).toEqual(ids.slice(0, 40));

    rmSync(path.join(work, "failat"));
    const resumed = await consolidate();

    expect(resumed.exitCode).toBe(0);
    const sent = prompts();
    expect(sent[3]).toContain(ids[40]!);
    expect(sent[3]).not.toContain(ids[39]!);
    expect(sources()).toEqual(ids);
  });

  test("50 entries missing a bridge with nothing pending take 3 bridge-only calls", async () => {
    putMany(50, false);
    await consolidate();
    const settled = prompts().length;
    // The page now covers every entry; strip the answers the stub filled so only bridges are missing.
    for (const file of readdirSync(path.join(root, "pehuapack", "entries"), { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".md")) continue;
      const full = path.join(root, "pehuapack", "entries", file);
      writeFileSync(full, readFileSync(full, "utf8").replace(/^keywords_es: .*\n/m, ""));
    }
    rmSync(path.join(home, "bridge-misses"), { recursive: true, force: true });

    const run = await consolidate();

    expect(run.exitCode).toBe(0);
    const bridgeOnly = prompts().slice(settled);
    expect(bridgeOnly).toHaveLength(3);
    for (const prompt of bridgeOnly) expect((/^Ids: (.*)$/m.exec(prompt)?.[1] ?? "").split(", ").length).toBeLessThanOrEqual(20);
  });

  test("small or large is chosen per batch, from that batch's entries only", async () => {
    const ids = putMany(25);
    // The 26th entry lands in the second batch and corrects the first, already consumed by batch one.
    put(mintUlid(Date.now() + 5), `corrects: [${ids[0]}]\n`);

    await consolidate();

    expect(prompts()).toHaveLength(2);
    expect(sizes()).toEqual(["small", "large"]);
  });
});
