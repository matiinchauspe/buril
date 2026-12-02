import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "../src/entry";
import { mintUlid } from "../src/ulid";
import { runCli, tempDir } from "./support/cli";

describe("a consolidation prompt carries only what changed", () => {
  let home: string;
  let root: string;
  let work: string;

  function stub(): void {
    const script = path.join(work, "stub.sh");
    writeFileSync(
      script,
      [
        "#!/bin/sh",
        `dir='${work}/prompts'; mkdir -p "$dir"`,
        `n=$(ls "$dir" | wc -l | tr -d ' ')`,
        `cat > "$dir/$n.txt"`,
        `printf 'Page says: carried state.\\n'`,
        `if [ -f '${work}/fill' ]; then`,
        `  ids=$(sed -n 's/^Ids: //p' "$dir/$n.txt" | tr -d ',')`,
        `  printf '\\n<!-- keywords_es -->\\n'; for id in $ids; do printf '%s: palabra\\n' "$id"; done`,
        `fi`,
        "",
      ].join("\n"),
    );
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
  }

  function put(id: string, extra = "", bridge = true): string {
    const now = new Date();
    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const dir = path.join(root, "pehuapack", "entries", year, month);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}-by-hand.md`);
    writeFileSync(
      file,
      `---\nid: ${id}\ntype: discovery\ntitle: T ${id.slice(-4)}\nproject: pehuapack\ntopic: stock\ncreated: ${year}-${month}-15T10:00:00-03:00\nsource: { agent: human }\n${bridge ? "keywords_es: [stock]\n" : ""}${extra}---\nA body.\n`,
    );
    return file;
  }

  const prompts = (): string[] => {
    const dir = path.join(work, "prompts");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .sort((a, b) => parseInt(a) - parseInt(b))
      .map((f) => readFileSync(path.join(dir, f), "utf8"));
  };

  const sweep = (): Promise<unknown> => runCli(["consolidate", "--pending"], { home });

  beforeEach(async () => {
    home = tempDir("home");
    root = tempDir("root");
    work = tempDir("work");
    await runCli(["init", "--root", root], { home });
    stub();
  });

  afterEach(() => {
    for (const dir of [home, root, work]) rmSync(dir, { recursive: true, force: true });
  });

  test("with a page, the prompt holds the page, the pending entry and the older entry it names, and no other", async () => {
    const [a, b, c] = [mintUlid(Date.now() - 3000), mintUlid(Date.now() - 2000), mintUlid(Date.now() - 1000)];
    put(a);
    put(b);
    put(c);
    await sweep();
    const fresh = mintUlid();
    put(fresh, `extends: [${a}]\n`);

    await sweep();

    const second = prompts()[1]!;
    expect(second).toContain("Page says: carried state.");
    expect(second).toContain(fresh);
    expect(second).toContain(a);
    expect(second).not.toContain(b);
    expect(second).not.toContain(c);
  });

  test("with no page and under 20 entries, the prompt holds every entry of the topic", async () => {
    const ids = [mintUlid(Date.now() - 2000), mintUlid(Date.now() - 1000), mintUlid()];
    for (const id of ids) put(id);

    await sweep();

    expect(prompts()).toHaveLength(1);
    for (const id of ids) expect(prompts()[0]).toContain(id);
  });

  test("the sweep still fills a bridge-less entry that is neither pending nor in the trimmed prompt", async () => {
    const [a, b] = [mintUlid(Date.now() - 2000), mintUlid(Date.now() - 1000)];
    const aFile = put(a, "", false);
    const bFile = put(b, "", false);
    await sweep();
    writeFileSync(path.join(work, "fill"), "");
    const fresh = mintUlid();
    put(fresh);

    await sweep();

    const [, pending, bridgeOnly] = prompts();
    expect(pending).toContain(fresh);
    expect(pending).not.toContain(`title: T ${a.slice(-4)}`);
    expect(bridgeOnly).toContain(`Ids: ${a}, ${b}`);
    for (const file of [aFile, bFile]) {
      const parsed = parseFrontmatter(readFileSync(file, "utf8"));
      if (typeof parsed === "string") throw new Error(parsed);
      expect(parsed.data.keywords_es).toEqual(["palabra"]);
    }
  });
});
