import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, tempDir } from "./support/cli";

setDefaultTimeout(30_000);

const SAVE = ["save", "--project", "pehuapack", "--agent", "claude-code", "--type", "decision", "--topic", "stock"];

async function waitFor(done: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(25);
  }
}

describe("a hung or failing consolidator", () => {
  let home: string;
  let root: string;
  let work: string;

  const page = (): string => path.join(root, "pehuapack", "stock.md");
  const log = (): string => (existsSync(path.join(home, "consolidate.log")) ? readFileSync(path.join(home, "consolidate.log"), "utf8") : "");

  function config(command: string, extra = ""): void {
    const script = path.join(work, `cmd-${Math.random().toString(36).slice(2)}.sh`);
    writeFileSync(script, `#!/bin/sh\n${command}\n`);
    chmodSync(script, 0o755);
    writeFileSync(
      path.join(home, "config.toml"),
      `root = ${JSON.stringify(root)}\n\n[consolidator]\n${extra}small = ${JSON.stringify(script)}\nlarge = ${JSON.stringify(script)}\n`,
    );
  }

  /** Saved with a root-only config, which spawns nothing, so each test decides what runs next. */
  async function saveQuietly(title: string): Promise<void> {
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n`);
    const saved = await runCli([...SAVE, "--keywords-es", "stock", "--title", title], { home, stdin: `${title} body.\n` });
    expect(saved.exitCode).toBe(0);
  }

  const HUNG = `cat >/dev/null\nsleep 60 &\necho $! > "$(dirname "$0")/sleeper.pid"\nwait`;
  const GOOD = `cat >/dev/null\nprintf 'A page.\\n'`;

  beforeEach(() => {
    home = tempDir("home");
    root = tempDir("root");
    work = tempDir("work");
  });

  afterEach(() => {
    for (const dir of [home, root, work]) rmSync(dir, { recursive: true, force: true });
  });

  test("a command that never exits is killed at the timeout, the page stays, and the next save past the backoff consolidates", async () => {
    await saveQuietly("First");
    config(GOOD, "timeout = 5\n");
    expect((await runCli(["consolidate", "--project", "pehuapack", "--topic", "stock"], { home })).exitCode).toBe(0);
    const before = readFileSync(page(), "utf8");

    await saveQuietly("Second");
    config(HUNG, "timeout = 0.5\n");
    const started = Date.now();
    const run = await runCli(["consolidate", "--project", "pehuapack", "--topic", "stock"], { home });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("timed out");
    expect(readFileSync(page(), "utf8")).toBe(before);
    expect(existsSync(path.join(home, "locks")) ? readdirSync(path.join(home, "locks")) : []).toEqual([]);

    const sleeper = Number(readFileSync(path.join(work, "sleeper.pid"), "utf8"));
    await waitFor(() => {
      try {
        process.kill(sleeper, 0);
        return false;
      } catch {
        return true;
      }
    }, "the hung command's child to die");

    config(GOOD, "timeout = 5\nbackoff = 0.1\n");
    await Bun.sleep(100);
    const third = await runCli([...SAVE, "--title", "Third"], { home, stdin: "Third body.\n" });
    expect(third.exitCode).toBe(0);
    await waitFor(() => /sources: \[.*,.*,.*\]/.test(readFileSync(page(), "utf8")), "the next save to consolidate all three");
  });

  test("a lock held by a live process for longer than the ceiling is stale", async () => {
    await saveQuietly("First");
    config(GOOD, "timeout = 1\n");
    mkdirSync(path.join(home, "locks"), { recursive: true });
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    writeFileSync(path.join(home, "locks", "pehuapack+stock.lock"), `${process.pid} ${hourAgo}\n`);
    const run = await runCli(["consolidate", "--project", "pehuapack", "--topic", "stock"], { home });
    expect(run.stdout).toContain("1 entries consolidated");
    expect(existsSync(page())).toBe(true);
  });

  test("a lock held by a live process within the ceiling still holds the topic", async () => {
    await saveQuietly("First");
    config(GOOD, "timeout = 600\n");
    mkdirSync(path.join(home, "locks"), { recursive: true });
    writeFileSync(path.join(home, "locks", "pehuapack+stock.lock"), `${process.pid} ${new Date().toISOString()}\n`);
    const run = await runCli(["consolidate", "--project", "pehuapack", "--topic", "stock"], { home });
    expect(run.stdout).toContain("0 entries consolidated");
    expect(existsSync(page())).toBe(false);
  });

  test("a failed background pass leaves a log line, and doctor reports it with the pending count", async () => {
    config(`cat >/dev/null\necho "login required" >&2\nexit 3`);
    const saved = await runCli([...SAVE, "--title", "First"], { home, stdin: "First body.\n" });
    expect(saved.exitCode).toBe(0);
    await waitFor(() => log().includes("exited 3"), "the failure in the log");
    expect(log()).toContain("pehuapack/stock");
    expect(log()).toContain("login required");

    const doctor = await runCli(["doctor"], { home });
    expect(doctor.stdout).toContain("pehuapack/stock");
    expect(doctor.stdout).toContain("1 pending");
    expect(doctor.stdout).toContain("exited 3");
  });

  test("a timed-out pass is logged as a timeout", async () => {
    await saveQuietly("First");
    config(HUNG, "timeout = 0.5\n");
    await runCli(["consolidate", "--project", "pehuapack", "--topic", "stock"], { home });
    expect(log()).toContain("timed out");
  });

  test("doctor stays quiet about the consolidator when nothing is pending or failed", async () => {
    await saveQuietly("First");
    config(GOOD);
    await runCli(["consolidate", "--project", "pehuapack", "--topic", "stock"], { home });
    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(0);
    expect(doctor.stdout).not.toContain("pending");
  });

  test("doctor accepts a config with no timeout and refuses a timeout or backoff that is not a positive number", async () => {
    config(GOOD);
    expect((await runCli(["doctor"], { home })).exitCode).toBe(0);
    config(GOOD, "timeout = 0\n");
    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(1);
    expect(doctor.stdout).toContain("timeout");
    config(GOOD, "backoff = -1\n");
    const backoff = await runCli(["doctor"], { home });
    expect(backoff.exitCode).toBe(1);
    expect(backoff.stdout).toContain("backoff");
  });
});

describe("names", () => {
  let home: string;
  let root: string;

  beforeEach(() => {
    home = tempDir("home");
    root = tempDir("root");
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "cat"\nlarge = "cat"\n`);
  });

  afterEach(() => {
    for (const dir of [home, root]) rmSync(dir, { recursive: true, force: true });
  });

  const save = (project: string, topic: string) =>
    runCli(["save", "--project", project, "--topic", topic, "--type", "decision", "--title", "T", "--agent", "x", "--body", "b"], { home });

  test("save refuses an upper-case project, an upper-case topic and the reserved index", async () => {
    for (const [project, topic, word] of [
      ["Pehuapack", "stock", "project"],
      ["pehuapack", "Stock", "topic"],
      ["pehuapack", "index", "reserved"],
    ] as const) {
      const run = await save(project, topic);
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain(word);
    }
    expect(readdirSync(root)).toEqual([]);
  });

  test("a session summary refuses an upper-case project too", async () => {
    const run = await runCli(["save", "--summary", "--project", "Pehuapack", "--title", "T", "--agent", "x", "--body", "b"], { home });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("project");
  });

  test("consolidate validates --project and --topic", async () => {
    for (const [project, topic] of [["Pehuapack", "stock"], ["pehuapack", "Stock"], ["pehuapack", "index"]]) {
      const run = await runCli(["consolidate", "--project", project!, "--topic", topic!], { home });
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toMatch(/project|topic|reserved/);
    }
  });

  test("migrate wiki refuses an upper-case project", async () => {
    const wiki = tempDir("wiki");
    try {
      writeFileSync(path.join(wiki, "raw.md"), "## 2026-11-06 Something\nBody.\n");
      const run = await runCli(["migrate", "wiki", "--dir", wiki, "--project", "Pehuapack"], { home });
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain("project");
    } finally {
      rmSync(wiki, { recursive: true, force: true });
    }
  });

  test("doctor rejects an entry under an upper-case project and one with the topic index", async () => {
    const id = "01JD8X4Q2M7R5T9WZ3B6C0HKNP";
    const put = (project: string, topic: string) => {
      const file = path.join(root, project, "entries", "2026", "11", `${id}-x.md`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(
        file,
        `---\nid: ${id}\ntype: decision\ntitle: X\nproject: ${project}\ntopic: ${topic}\ncreated: 2026-11-06T09:47:00-03:00\nsource: { agent: x }\n---\nBody.\n`,
      );
    };
    put("Pehuapack", "stock");
    const upper = await runCli(["doctor"], { home });
    expect(upper.stdout).toContain("project");
    rmSync(path.join(root, "Pehuapack"), { recursive: true });
    put("pehuapack", "index");
    const reserved = await runCli(["doctor"], { home });
    expect(reserved.stdout).toContain("reserved");
  });
});
