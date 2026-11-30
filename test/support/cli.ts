import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const CLI_ENTRY = path.join(import.meta.dir, "..", "..", "src", "cli.ts");

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Tests see only what the process prints and leaves on disk. The TypeScript entry runs
 * directly, not the compiled binary, to keep the suite fast.
 * `process.execPath` is absolute so a test that overrides the child's PATH cannot lose Bun.
 */
export async function runCli(
  args: string[],
  options: { home: string; stdin?: string; env?: Record<string, string> },
): Promise<CliResult> {
  const proc = Bun.spawn([process.execPath, "run", CLI_ENTRY, ...args], {
    env: { ...process.env, ...options.env, BURIL_HOME: options.home },
    stdin: options.stdin !== undefined ? new TextEncoder().encode(options.stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

export function tempDir(label: string): string {
  return mkdtempSync(path.join(tmpdir(), `buril-${label}-`));
}

/** A save launches the configured command in the background; `init` configures real `claude`. */
export async function initWithoutModel(home: string, root: string): Promise<void> {
  await runCli(["init", "--root", root], { home });
  writeFileSync(
    path.join(home, "config.toml"),
    `root = ${JSON.stringify(root)}\n\n[consolidator]\nsmall = "cat >/dev/null; exit 1"\nlarge = "cat >/dev/null; exit 1"\n`,
  );
}
