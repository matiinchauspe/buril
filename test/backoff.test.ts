import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, tempDir } from "./support/cli";

setDefaultTimeout(30_000);

const save = (topic: string, title: string) => [
  "save", "--project", "pehuapack", "--agent", "claude-code", "--type", "decision", "--topic", topic, "--title", title,
];

async function waitFor(done: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(25);
  }
}

describe("a consolidator that keeps failing", () => {
  let home: string;
  let root: string;
  let work: string;

  const page = (topic: string): string => path.join(root, "pehuapack", `${topic}.md`);
  const sources = (topic: string): number => {
    if (!existsSync(page(topic))) return 0;
    const match = /sources: \[(.*)\]/.exec(readFileSync(page(topic), "utf8"));
    return match?.[1] ? match[1].split(",").length : 0;
  };
  const calls = (): number =>
    existsSync(path.join(work, "calls.txt")) ? readFileSync(path.join(work, "calls.txt"), "utf8").trim().split("\n").length : 0;
  const failing = (on: boolean): void => {
    if (on) writeFileSync(path.join(work, "fail"), "");
    else rmSync(path.join(work, "fail"), { force: true });
  };

  let backoffSeconds = 600;
  function configure(backoff: number): void {
    backoffSeconds = backoff;
    const script = path.join(work, "stub.sh");
    writeFileSync(
      script,
      `#!/bin/sh\ncat >/dev/null\necho run >> "${work}/calls.txt"\nif [ -f "${work}/fail" ]; then echo "login required" >&2; exit 1; fi\nprintf 'A page.\\n'\n`,
    );
    chmodSync(script, 0o755);
    writeFileSync(
      path.join(home, "config.toml"),
      `root = ${JSON.stringify(root)}\n\n[consolidator]\nbackoff = ${backoff}\nsmall = ${JSON.stringify(script)}\nlarge = ${JSON.stringify(script)}\n`,
    );
  }

  /** A root-only config spawns nothing, so each test decides what runs next. */
  async function saveQuietly(topic: string, title: string): Promise<void> {
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n`);
    const saved = await runCli(save(topic, title), { home, stdin: `${title} body.\n` });
    expect(saved.exitCode).toBe(0);
    configure(backoffSeconds);
  }

  const consolidate = (topic: string) => runCli(["consolidate", "--project", "pehuapack", "--topic", topic], { home });

  beforeEach(() => {
    home = tempDir("home");
    root = tempDir("root");
    work = tempDir("work");
    configure(600);
  });

  afterEach(() => {
    for (const dir of [home, root, work]) rmSync(dir, { recursive: true, force: true });
  });

  test("a sweep stops after three topics fail in a row and says how many it left pending", async () => {
    for (const topic of ["alpha", "bravo", "charlie", "delta", "echo"]) await saveQuietly(topic, `About ${topic}`);
    failing(true);
    const sweep = await runCli(["consolidate", "--pending"], { home });
    expect(sweep.exitCode).toBe(1);
    expect(calls()).toBe(3);
    expect(sweep.stderr).toContain("3 failures in a row");
    expect(sweep.stderr).toContain("5 topics left pending");
  });

  test("a save right after a failed pass spawns nothing for the topic; after the wait it does", async () => {
    configure(2);
    await saveQuietly("stock", "First");
    failing(true);
    expect((await consolidate("stock")).exitCode).toBe(1);
    const failedAt = Date.now();
    failing(false);

    expect((await runCli(save("stock", "Second"), { home, stdin: "Second body.\n" })).exitCode).toBe(0);
    await Bun.sleep(700);
    expect(calls()).toBe(1);
    expect(existsSync(page("stock"))).toBe(false);

    await Bun.sleep(Math.max(0, failedAt + 2_100 - Date.now()));
    expect((await runCli(save("stock", "Third"), { home, stdin: "Third body.\n" })).exitCode).toBe(0);
    await waitFor(() => sources("stock") === 3, "the save after the wait to consolidate");
  });

  test("the wait grows with the topic's failures in a row", async () => {
    configure(10);
    const ago = new Date(Date.now() - 15_000).toISOString();
    writeFileSync(
      path.join(home, "consolidate.log"),
      `${ago} pehuapack/stock consolidator exited 1: login required\n` +
        `${ago} pehuapack/stock consolidator exited 1: login required\n` +
        `${ago} pehuapack/orders consolidator exited 1: login required\n`,
    );
    expect((await runCli(save("stock", "Twice failed"), { home, stdin: "Body.\n" })).exitCode).toBe(0);
    expect((await runCli(save("orders", "Once failed"), { home, stdin: "Body.\n" })).exitCode).toBe(0);
    await waitFor(() => sources("orders") === 1, "the topic that failed once to consolidate");
    await Bun.sleep(300);
    expect(calls()).toBe(1);
    expect(existsSync(page("stock"))).toBe(false);
  });

  test("consolidate --project --topic runs a backed-off topic anyway", async () => {
    await saveQuietly("stock", "First");
    failing(true);
    expect((await consolidate("stock")).exitCode).toBe(1);
    failing(false);
    const run = await consolidate("stock");
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("1 entries consolidated");
  });

  test("a successful pass clears the topic's backoff", async () => {
    await saveQuietly("stock", "First");
    failing(true);
    expect((await consolidate("stock")).exitCode).toBe(1);
    failing(false);
    expect((await consolidate("stock")).exitCode).toBe(0);

    expect((await runCli(save("stock", "Second"), { home, stdin: "Second body.\n" })).exitCode).toBe(0);
    await waitFor(() => sources("stock") === 2, "the save after the success to consolidate");

    const doctor = await runCli(["doctor"], { home });
    const failures = doctor.stdout.split("\n").filter((l) => l.startsWith("NOTE consolidator failure"));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("login required");
  });
});
