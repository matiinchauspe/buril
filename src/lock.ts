import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { burilHome, locksDir } from "./paths";

/** An unreadable lock this old was left half-written by a crash, not by a writer still at it. */
const TORN_LOCK_MS = 10_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function stale(file: string, maxAgeMs: number): boolean {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  const [first, stamp] = text.trim().split(" ");
  const pid = Number(first);
  if (Number.isInteger(pid) && pid > 0) {
    if (!alive(pid)) return true;
    // A live PID can be a recycled one or a holder stuck outside its own timeout; the age decides.
    const taken = Date.parse(stamp ?? "");
    return Number.isFinite(taken) && Date.now() - taken > maxAgeMs;
  }
  try {
    return Date.now() - statSync(file).mtimeMs > TORN_LOCK_MS;
  } catch {
    return false;
  }
}

export interface TopicLock {
  release(): void;
}

/**
 * Null when a live holder has the topic: that holder rechecks pending after it releases, so
 * a caller that arrives meanwhile has nothing to wait for. `maxAgeMs` defaults to Infinity, so a
 * live holder is never taken over.
 */
export function acquireTopicLock(
  project: string,
  topic: string,
  home: string = burilHome(),
  maxAgeMs: number = Infinity,
): TopicLock | null {
  const dir = locksDir(home);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${encodeURIComponent(project)}+${encodeURIComponent(topic)}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, `${process.pid} ${new Date().toISOString()}\n`, { flag: "wx" });
      return { release: () => rmSync(file, { force: true }) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!stale(file, maxAgeMs)) return null;
      rmSync(file, { force: true });
    }
  }
  return null;
}
