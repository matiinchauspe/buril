import { homedir } from "node:os";
import path from "node:path";

/** The only reader of BURIL_HOME, so every caller agrees on the home. */
export function burilHome(): string {
  return process.env.BURIL_HOME ?? path.join(homedir(), ".buril");
}

export function configPath(home: string = burilHome()): string {
  return path.join(home, "config.toml");
}

export function indexPath(home: string = burilHome()): string {
  return path.join(home, "index.sqlite");
}

export function homeEnv(home: string): Record<string, string> {
  return { BURIL_HOME: home };
}

export function logPath(home: string = burilHome()): string {
  return path.join(home, "consolidate.log");
}

export function locksDir(home: string = burilHome()): string {
  return path.join(home, "locks");
}

export function bridgeMissesDir(home: string = burilHome()): string {
  return path.join(home, "bridge-misses");
}
