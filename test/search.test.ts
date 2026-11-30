import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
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

  test.each(["supersedes", "retracts", "extends", "corrects"])("a hit on an entry named by %s shows who names it", async (relation) => {
    const old = await saveEntry("Old claim", "stock", "The old claim about zucchini.\n");
    const oldId = path.basename(old).slice(0, 26);
    const newer = await runCli(
      [...SAVE, "--type", "decision", "--topic", "stock", "--title", "Newer", `--${relation}`, oldId],
      { home, stdin: "A change.\n" },
    );
    const newerId = path.basename(newer.stdout.trim()).slice(0, 26);

    const out = await search("zucchini");
    expect(out).toContain(old);
    expect(out).toContain(`corrected by ${newerId.slice(0, 8)}`);
    expect(await search("Newer")).not.toContain("corrected by");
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
