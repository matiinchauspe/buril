import { appendFileSync, readFileSync } from "node:fs";
import { logPath } from "./paths";

/** One line per failure, so the log is greppable and `doctor` can show the tail. */
export function logFailure(home: string, project: string, topic: string, message: string): void {
  const line = `${new Date().toISOString()} ${project}/${topic} ${message.replace(/\s+/g, " ").trim()}\n`;
  try {
    appendFileSync(logPath(home), line);
  } catch {
    // A log that cannot be written must not mask the failure it was recording.
  }
}

export function recentFailures(home: string, count: number): string[] {
  try {
    return readFileSync(logPath(home), "utf8").split("\n").filter(Boolean).slice(-count);
  } catch {
    return [];
  }
}
