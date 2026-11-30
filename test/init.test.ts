import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";
import { runCli, tempDir } from "./support/cli";

describe("buril init and doctor on the config", () => {
  let home: string;
  let root: string;

  beforeEach(() => {
    home = tempDir("home");
    root = tempDir("root");
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  test("init --root writes config.toml carrying root, and doctor passes on it", async () => {
    const init = await runCli(["init", "--root", root], { home });
    expect(init.exitCode).toBe(0);
    const config = readFileSync(path.join(home, "config.toml"), "utf8");
    expect(config).toContain(`root = ${JSON.stringify(root)}`);
    const parsed = parse(config) as { consolidator: { small: string; large: string } };
    const trimmed = '--tools "" --setting-sources "" --strict-mcp-config --disable-slash-commands --no-session-persistence --output-format json';
    expect(parsed.consolidator.small).toBe(`claude -p --model haiku ${trimmed}`);
    expect(parsed.consolidator.large).toBe(`claude -p --model sonnet ${trimmed}`);

    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(0);
    expect(doctor.stdout).toContain("ok");
  });

  test("init twice with the same root leaves the config alone; a different root is refused", async () => {
    await runCli(["init", "--root", root], { home });
    const before = readFileSync(path.join(home, "config.toml"), "utf8");

    const again = await runCli(["init", "--root", root], { home });
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toContain("unchanged");

    const other = await runCli(["init", "--root", path.join(root, "elsewhere")], { home });
    expect(other.exitCode).toBe(1);
    expect(other.stderr).toContain("already sets root");
    expect(readFileSync(path.join(home, "config.toml"), "utf8")).toBe(before);
  });

  test("doctor names the missing config", async () => {
    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(1);
    expect(doctor.stdout).toContain("no config");
  });

  test("doctor reports a config missing either command of the small/large pair", async () => {
    for (const [present, missing] of [["small", "large"], ["large", "small"]] as const) {
      writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n\n[consolidator]\n${present} = "cat"\n`);
      const doctor = await runCli(["doctor"], { home });
      expect(doctor.exitCode).toBe(1);
      expect(doctor.stdout).toContain(`no \`[consolidator] ${missing}\` command`);
      expect(doctor.stdout).not.toContain(`no \`[consolidator] ${present}\``);
    }
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(root)}\n`);
    const bare = await runCli(["doctor"], { home });
    expect(bare.stdout).toContain("[consolidator] small");
    expect(bare.stdout).toContain("[consolidator] large");
  });

  test("doctor names a config that is not valid TOML", async () => {
    writeFileSync(path.join(home, "config.toml"), "root = [unterminated");
    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(1);
    expect(doctor.stdout).toContain("not valid TOML");
  });

  test("doctor names a config without root", async () => {
    writeFileSync(path.join(home, "config.toml"), "# nothing here\n");
    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(1);
    expect(doctor.stdout).toContain("no `root`");
  });

  test("doctor names a root that is not a directory", async () => {
    writeFileSync(path.join(home, "config.toml"), `root = ${JSON.stringify(path.join(root, "missing"))}\n`);
    const doctor = await runCli(["doctor"], { home });
    expect(doctor.exitCode).toBe(1);
    expect(doctor.stdout).toContain("is not a directory");
    expect(existsSync(path.join(root, "missing"))).toBe(false);
  });
});
