import { appendFileSync, readFileSync } from "node:fs";
import { logPath } from "./paths";

/** Logged after a pass succeeds on a failing topic, so the topic's run of failures ends there. */
const RECOVERED = "ok";
/** Caps the wait at 64x the base: about an hour at the default 60 s. */
const MAX_DOUBLINGS = 6;

interface LogLine {
  line: string;
  at: number;
  key: string;
  message: string;
}

function readLog(home: string): LogLine[] {
  let text: string;
  try {
    text = readFileSync(logPath(home), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [stamp = "", key = "", ...words] = line.split(" ");
      return { line, at: Date.parse(stamp), key, message: words.join(" ") };
    });
}

function append(home: string, project: string, topic: string, message: string): void {
  const line = `${new Date().toISOString()} ${project}/${topic} ${message.replace(/\s+/g, " ").trim()}\n`;
  try {
    appendFileSync(logPath(home), line);
  } catch {
    // A log that cannot be written must not mask the failure it was recording.
  }
}

/** One line per failure, so the log is greppable and `doctor` can show the tail. */
export function logFailure(home: string, project: string, topic: string, message: string): void {
  append(home, project, topic, message);
}

function failuresInARow(lines: LogLine[], key: string): LogLine[] {
  const own = lines.filter((l) => l.key === key);
  const recovered = own.findLastIndex((l) => l.message === RECOVERED);
  return own.slice(recovered + 1);
}

export function logRecovery(home: string, project: string, topic: string): void {
  if (failuresInARow(readLog(home), `${project}/${topic}`).length > 0) append(home, project, topic, RECOVERED);
}

/** Milliseconds until a save may try the topic again; 0 means now. */
export function backoffLeft(home: string, project: string, topic: string, backoffMs: number): number {
  const failures = failuresInARow(readLog(home), `${project}/${topic}`);
  const last = failures.at(-1);
  if (!last || Number.isNaN(last.at)) return 0;
  const wait = backoffMs * 2 ** Math.min(failures.length - 1, MAX_DOUBLINGS);
  return Math.max(0, last.at + wait - Date.now());
}

export function recentFailures(home: string, count: number): string[] {
  return readLog(home)
    .filter((l) => l.message !== RECOVERED)
    .slice(-count)
    .map((l) => l.line);
}
