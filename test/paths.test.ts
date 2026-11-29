import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { burilHome, configPath } from "../src/paths";

describe("BURIL_HOME resolution", () => {
  const original = process.env.BURIL_HOME;

  afterEach(() => {
    if (original === undefined) delete process.env.BURIL_HOME;
    else process.env.BURIL_HOME = original;
  });

  test("defaults to ~/.buril when BURIL_HOME is unset", () => {
    delete process.env.BURIL_HOME;
    expect(burilHome()).toBe(path.join(homedir(), ".buril"));
  });

  test("honours BURIL_HOME when set", () => {
    process.env.BURIL_HOME = "/tmp/some-buril-home";
    expect(burilHome()).toBe("/tmp/some-buril-home");
    expect(configPath()).toBe("/tmp/some-buril-home/config.toml");
  });

  test("no module other than paths.ts reads BURIL_HOME", () => {
    const srcDir = path.join(import.meta.dir, "..", "src");
    const readers = readdirSync(srcDir).filter((f) =>
      readFileSync(path.join(srcDir, f), "utf8").includes("env.BURIL_HOME"),
    );
    expect(readers).toEqual(["paths.ts"]);
  });
});
