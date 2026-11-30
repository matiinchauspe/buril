import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, tempDir } from "./support/cli";

const SAVE = ["save", "--project", "pehuapack", "--agent", "claude-code", "--type", "decision"];

async function waitFor(done: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(25);
  }
}

setDefaultTimeout(30_000);

/**
 * Reading a FIFO blocks until a writer opens it, so holding the writer decides when the code under
 * test moves on: that pins an interleaving where a sleep would only make it likely.
 */
function hold(fifo: string): { ready: Promise<void>; release(): Promise<void> } {
  const proc = Bun.spawn(["sh", "-c", `exec 3>"${fifo}"; echo ready; cat >&3`], { stdin: "pipe", stdout: "pipe" });
  let opened = false;
  const ready = proc.stdout.getReader().read().then(() => {
    opened = true;
  });
  return {
    ready,
    async release() {
      if (opened) proc.stdin.end();
      else proc.kill();
      await proc.exited;
    },
  };
}

describe("per-topic lock", () => {
  let home: string;
  let root: string;
  let work: string;

  function stub(body: string): void {
    const script = path.join(work, "stub.sh");
    writeFileSync(script, `#!/bin/sh\ncat >> "${work}/prompts.txt"\n${body}\nprintf 'A page.\\n'\n`);
    chmodSync(script, 0o755);
    writeFileSync(path.join(home, "config.toml"), `root = "${root}"\n\n[consolidator]\nsmall = "${script}"\nlarge = "${script}"\n`);
  }

  const serialBody = (): string =>
    `mkdir "${work}/inside" 2>/dev/null || echo overlap >> "${work}/overlap.txt"\necho run >> "${work}/calls.txt"\nsleep 0.6\nrmdir "${work}/inside"`;

  const page = (topic = "stock"): string => path.join(root, "pehuapack", `${topic}.md`);
  const sources = (topic = "stock"): string[] =>
    (/^sources: \[(.*)\]$/m.exec(readFileSync(page(topic), "utf8"))?.[1] ?? "").split(", ").filter(Boolean);
  const locks = (): string[] => (existsSync(path.join(home, "locks")) ? readdirSync(path.join(home, "locks")) : []);

  async function save(topic: string, title: string, from: string = home): Promise<string> {
    const saved = await runCli([...SAVE, "--topic", topic, "--title", title], { home: from, stdin: `${title} body.\n` });
    expect(saved.exitCode).toBe(0);
    return path.basename(saved.stdout.trim()).slice(0, 26);
  }

  beforeEach(async () => {
    home = tempDir("home");
    root = tempDir("root");
    work = tempDir("work");
    await runCli(["init", "--root", root], { home });
  });

  afterEach(async () => {
    // A child left blocked on a FIFO would never exit; a writer that keeps opening it lets any reader through.
    const drain = Bun.spawn(["sh", "-c", `while :; do for f in "${root}"/pehuapack/entries/zz-gate.md "${root}"/pehuapack/index.md; do [ -p "$f" ] && : > "$f"; done; done`]);
    await Bun.sleep(300);
    drain.kill();
    for (const dir of [home, root, work]) rmSync(dir, { recursive: true, force: true });
  });

  test("two children on one topic never write its page at the same time, and no entry is lost", async () => {
    stub(serialBody());
    const ids = await Promise.all([save("stock", "One"), save("stock", "Two"), save("stock", "Three")]);

    await waitFor(() => existsSync(page()) && sources().length === 3 && locks().length === 0, "all three entries in the page");
    expect(sources().sort()).toEqual([...ids].sort());
    expect(existsSync(path.join(work, "overlap.txt"))).toBe(false);
  });

  test("an entry saved while a pass runs is in the page when the last child exits", async () => {
    stub(serialBody());
    const first = await save("stock", "First");
    await waitFor(() => existsSync(path.join(work, "calls.txt")), "the first pass to start");
    const second = await save("stock", "Second");

    await waitFor(() => existsSync(page()) && sources().length === 2 && locks().length === 0, "the late entry in the page");
    expect(sources().sort()).toEqual([first, second].sort());
  });

  test("an entry saved during the holder's final scan is in the page when the last child exits", async () => {
    stub("");
    const quiet = tempDir("quiet");
    writeFileSync(path.join(quiet, "config.toml"), `root = "${root}"\n`);
    const gate = path.join(root, "pehuapack", "entries", "zz-gate.md");
    mkdirSync(path.dirname(gate), { recursive: true });
    Bun.spawnSync(["mkfifo", gate]);
    const first = await save("stock", "First");

    let stopped = false;
    let stop!: () => void;
    const stopping = new Promise<void>((resolve) => {
      stop = () => {
        stopped = true;
        resolve();
      };
    });
    let late = "";
    // Scan 1 finds First; scan 2 is the holder's last, and the entry lands after it listed the files.
    const serving = (async () => {
      for (let scan = 1; !stopped; scan++) {
        const writer = hold(gate);
        const arrived = await Promise.race([writer.ready.then(() => true), stopping.then(() => false)]);
        if (arrived && scan === 2) {
          // The save's own child may start after the holder is done, so run one explicitly while the lock is held.
          late = await save("stock", "Second", quiet);
          const child = await runCli(["consolidate", "--project", "pehuapack", "--topic", "stock"], { home });
          expect(child.exitCode).toBe(0);
        }
        await writer.release();
      }
    })();

    try {
      await waitFor(() => late !== "" && existsSync(page()) && sources().length === 2 && locks().length === 0, "the late entry in the page");
      expect(sources().sort()).toEqual([first, late].sort());
    } finally {
      stop();
      await serving;
    }
  });

  test("two topics of one project consolidating at once both end up in the index", async () => {
    stub("");
    const index = path.join(root, "pehuapack", "index.md");
    mkdirSync(path.dirname(index), { recursive: true });
    Bun.spawnSync(["mkfifo", index]);
    // Code that reads the index to edit it parks both children on these writers, each holding the same stale text.
    const writers = [hold(index), hold(index)];
    await Promise.all([save("stock", "Stock"), save("orders", "Orders")]);
    const bothDone = (): boolean => existsSync(page("stock")) && existsSync(page("orders")) && locks().length === 0;
    await Promise.race([Promise.all(writers.map((w) => w.ready)), waitFor(bothDone, "both pages")]);
    await Promise.all(writers.map((w) => w.release()));

    await waitFor(bothDone, "both pages");
    const lines = readFileSync(index, "utf8").split("\n").filter((l) => l.startsWith("- ["));
    expect(lines.sort()).toEqual(["- [orders](orders.md) — 1 entries", "- [stock](stock.md) — 1 entries"]);
  });

  test("a lock left by a dead PID is taken over, not waited on", async () => {
    stub("echo run >> \"" + work + "/calls.txt\"");
    const dead = Bun.spawn(["true"]);
    await dead.exited;
    mkdirSync(path.join(home, "locks"), { recursive: true });
    writeFileSync(path.join(home, "locks", "pehuapack+stock.lock"), `${dead.pid} 2026-11-29T00:00:00.000Z\n`);

    const id = await save("stock", "Orphaned");
    await waitFor(() => existsSync(page()) && locks().length === 0, "the page despite the dead lock");
    expect(sources()).toEqual([id]);
  });

  test("a lock held by a live PID is respected: the child exits without consolidating", async () => {
    stub(`echo run >> "${work}/calls.txt"`);
    mkdirSync(path.join(home, "locks"), { recursive: true });
    const held = path.join(home, "locks", "pehuapack+stock.lock");
    writeFileSync(held, `${process.pid} ${new Date().toISOString()}\n`);

    await save("stock", "Held");
    await Bun.sleep(800);

    expect(existsSync(page())).toBe(false);
    expect(existsSync(path.join(work, "calls.txt"))).toBe(false);
    expect(existsSync(held)).toBe(true);
  });

  test("different topics consolidate in parallel", async () => {
    // Each run waits until the other is inside too: serial runs would never meet and time out.
    stub(
      `touch "${work}/in.$$"\nfor i in $(seq 1 100); do [ "$(ls "${work}" | grep -c '^in\\.')" -ge 2 ] && break; sleep 0.05; done\nls "${work}" | grep -c '^in\\.' >> "${work}/met.txt"`,
    );
    await Promise.all([save("stock", "Stock one"), save("orders", "Orders one")]);

    await waitFor(() => existsSync(page("stock")) && existsSync(page("orders")), "both pages");
    expect(readFileSync(path.join(work, "met.txt"), "utf8").trim().split("\n")).toEqual(["2", "2"]);
  });
});
