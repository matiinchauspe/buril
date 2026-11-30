import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mintUlid } from "../src/ulid";
import { initWithoutModel, runCli, tempDir } from "./support/cli";

const SAVE = ["save", "--project", "pehuapack", "--agent", "claude-code"];

describe("buril search", () => {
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

  const saveEntry = async (title: string, keywords: string, body: string, topic = "stock") =>
    (
      await runCli(
        [...SAVE, "--type", "decision", "--topic", topic, "--title", title, "--keywords-es", keywords],
        { home, stdin: body },
      )
    ).stdout.trim();

  const search = async (...args: string[]) => {
    const result = await runCli(["search", ...args], { home });
    expect(result.exitCode).toBe(0);
    return result.stdout;
  };

  test("finds an entry by a word that appears only in its keywords_es", async () => {
    const file = await saveEntry("Reservation lowers stock", "memoria,reserva,saldo", "The movement is minus N.\n");
    const out = await search("recuerdo", "memoria");
    expect(out).toContain(file);
    expect(await search("recuerdo")).not.toContain(file);
  });

  test("runs the fixed pipeline: case, diacritics, punctuation, stopwords, prefix", async () => {
    const file = await saveEntry("Cancelación libera reservas", "cancelacion", "Frees the reserved units.\n");
    expect(await search("¡CANCELACIÓN!")).toContain(file);
    expect(await search("la", "de", "the", "cancel")).toContain(file);
    expect(await search("reserva")).toContain(file);
    expect(await search("la", "de", "the")).toBe("");
  });

  test("ranks a title match above a body mention", async () => {
    const weak = await saveEntry("Unrelated note", "otros", "mentions invoice once.\n");
    const strong = await saveEntry("Invoice numbering", "factura", "How numbers are assigned.\n");
    const lines = (await search("invoice")).trim().split("\n");
    expect(lines.findIndex((l) => l.includes(strong))).toBeLessThan(lines.findIndex((l) => l.includes(weak)));
  });

  test("returns entries, pages and sessions", async () => {
    const entry = await saveEntry("Stock entry", "stock", "zebra in an entry.\n");
    const session = (
      await runCli([...SAVE, "--summary", "--title", "Stock session", "--keywords-es", "stock"], {
        home,
        stdin: "zebra in a session.\n",
      })
    ).stdout.trim();
    const page = path.join(root, "pehuapack", "stock.md");
    writeFileSync(page, "---\nsources: []\n---\n# Stock\nzebra on the page.\n");
    const out = await search("zebra");
    for (const file of [entry, session, page]) expect(out).toContain(file);
    expect(out).toMatch(/^entry\b/m);
    expect(out).toMatch(/^session\b/m);
    expect(out).toMatch(/^page\b/m);
  });

  test("finds a file edited or added on disk by the next search, with no rescan command", async () => {
    const file = await saveEntry("Stock entry", "stock", "alpha.\n");
    expect(await search("alpha")).toContain(file);

    const text = await Bun.file(file).text();
    writeFileSync(file, text.replace("alpha.", "alpha and gamma, longer now.") );
    expect(await search("gamma")).toContain(file);

    const added = path.join(root, "pehuapack", "entries", "2026", "11", "01JD8X4Q2M7R5T9WZ3B6C0HKNP-hand-written.md");
    mkdirSync(path.dirname(added), { recursive: true });
    writeFileSync(added, "---\nid: 01JD8X4Q2M7R5T9WZ3B6C0HKNP\ntitle: Hand written\nkeywords_es: [artesanal]\n---\ndelta body\n");
    expect(await search("artesanal")).toContain(added);

    rmSync(added);
    expect(await search("artesanal")).toBe("");
  });

  test("deleting index.sqlite loses nothing", async () => {
    await saveEntry("Stock entry", "memoria", "omega.\n");
    const before = await search("omega");
    expect(before).not.toBe("");
    expect(existsSync(path.join(home, "index.sqlite"))).toBe(true);
    rmSync(path.join(home, "index.sqlite"), { force: true });
    expect(await search("omega")).toBe(before);
  });

  test("a file whose mtime moves but whose size does not is still reindexed", async () => {
    const file = await saveEntry("Stock entry", "stock", "aaaa one.\n");
    await search("aaaa");
    writeFileSync(file, (await Bun.file(file).text()).replace("aaaa", "bbbb"));
    const later = new Date(Date.now() + 5000);
    utimesSync(file, later, later);
    expect(await search("bbbb")).toContain(file);
  });

  test("--project narrows the hits and a missing config is a stderr fault", async () => {
    const mine = await saveEntry("Stock entry", "stock", "shared word kiwi.\n");
    await runCli(["save", "--project", "other", "--agent", "x", "--type", "decision", "--topic", "t", "--title", "Other", "--keywords-es", "kiwi"], { home, stdin: "kiwi.\n" });
    const narrowed = await search("kiwi", "--project", "pehuapack");
    expect(narrowed).toContain(mine);
    expect(narrowed).not.toContain("/other/");

    const bare = await runCli(["search", "kiwi"], { home: tempDir("empty") });
    expect(bare.exitCode).toBe(1);
    expect(bare.stderr).toContain("buril init");
  });

  const rootIds = (): string[] =>
    (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => /\/(entries|sessions)\//.test(`/${f}`) && f.endsWith(".md"))
      .map((f) => path.basename(f).slice(0, 26));

  const shortOf = (id: string): string => {
    const others = rootIds().filter((other) => other !== id);
    let length = 8;
    while (others.some((other) => other.startsWith(id.slice(0, length)))) length++;
    return id.slice(0, length);
  };

  const handWrite = (id: string, title: string, body: string, relation = ""): string => {
    const file = path.join(root, "pehuapack", "entries", "2026", "11", `${id}-hand-written.md`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `---\nid: ${id}\ntitle: ${title}\n${relation}---\n${body}\n`);
    return file;
  };

  test("two entries saved within the same second print different short ids, of 8 characters at least", async () => {
    const second = Math.floor(Date.UTC(2026, 10, 30, 12) / 1024) * 1024;
    const first = mintUlid(second, new Uint8Array(10).fill(1));
    const twin = mintUlid(second + 400, new Uint8Array(10).fill(2));
    expect(twin.slice(0, 8)).toBe(first.slice(0, 8));
    handWrite(first, "First quince", "quince one.");
    handWrite(twin, "Twin quince", "quince two.", `corrects: [${first}]\n`);

    const lines = (await search("quince")).split("\n");
    const printed = (title: string) => lines.find((l) => l.endsWith(`\t${title}`))?.split("\t")[2];
    const [a, b] = [printed("First quince"), printed("Twin quince")];
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
    expect(a!.length).toBeGreaterThanOrEqual(8);
    expect(first.startsWith(a!)).toBe(true);
    expect(twin.startsWith(b!)).toBe(true);
    expect(lines).toContain(`  corrected by ${b}`);
  });

  test("an entry no other id shares 8 characters with prints exactly 8", async () => {
    const lone = mintUlid(Date.UTC(2026, 0, 1));
    handWrite(lone, "Lone quince", "quince alone.");
    handWrite(mintUlid(Date.UTC(2026, 5, 1)), "Other", "nothing here.");
    expect(await search("quince")).toContain(`\t${lone.slice(0, 8)}\tLone quince`);
  });

  const saveNaming = async (relation: string, target: string, title = "Newer") =>
    path
      .basename(
        (
          await runCli([...SAVE, "--type", "decision", "--topic", "stock", "--title", title, `--${relation}`, target], {
            home,
            stdin: "A change.\n",
          })
        ).stdout.trim(),
      )
      .slice(0, 26);

  test.each([
    ["supersedes", "superseded by"],
    ["retracts", "retracted by"],
    ["extends", "extended by"],
    ["corrects", "corrected by"],
  ])("a hit on an entry named by %s shows %s and no other label", async (relation, label) => {
    const old = await saveEntry("Old claim", "stock", "The old claim about zucchini.\n");
    const newerId = await saveNaming(relation, path.basename(old).slice(0, 26));

    const out = await search("zucchini");
    expect(out).toContain(old);
    expect(out).toContain(`${label} ${shortOf(newerId)}`);
    expect(out.match(/ by /g)).toHaveLength(1);
    expect(await search("Newer")).not.toContain(" by ");
  });

  test("an entry named by two later entries under different relations shows both labels", async () => {
    const old = await saveEntry("Old claim", "stock", "The old claim about zucchini.\n");
    const oldId = path.basename(old).slice(0, 26);
    const extender = await saveNaming("extends", oldId, "Extender");
    const corrector = await saveNaming("corrects", oldId, "Corrector");

    const out = await search("zucchini");
    const labels = out.split("\n").filter((l) => l.includes(" by "));
    expect(labels).toEqual([`  extended by ${shortOf(extender)}`, `  corrected by ${shortOf(corrector)}`]);
  });

  test("an index built before relations carried their name is rebuilt, not misread", async () => {
    const old = await saveEntry("Old claim", "stock", "The old claim about zucchini.\n");
    const extender = await saveNaming("extends", path.basename(old).slice(0, 26));
    await search("zucchini");
    const db = new Database(path.join(home, "index.sqlite"));
    db.run("ALTER TABLE relations DROP COLUMN relation");
    db.close();

    const out = await search("zucchini");
    expect(out).toContain(`extended by ${shortOf(extender)}`);
    expect(out).not.toContain("corrected by");
  });

  test("a relation survives the index being rebuilt and goes when the corrector is deleted", async () => {
    const old = await saveEntry("Old claim", "stock", "The old claim about zucchini.\n");
    const newer = (
      await runCli([...SAVE, "--type", "decision", "--topic", "stock", "--title", "Newer", "--corrects", path.basename(old).slice(0, 26)], {
        home,
        stdin: "A change.\n",
      })
    ).stdout.trim();
    expect(await search("zucchini")).toContain("corrected by");
    rmSync(path.join(home, "index.sqlite"), { force: true });
    expect(await search("zucchini")).toContain("corrected by");
    rmSync(newer);
    expect(await search("zucchini")).not.toContain("corrected by");
  });
});
