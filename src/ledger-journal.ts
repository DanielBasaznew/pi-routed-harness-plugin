import { closeSync, fsyncSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LedgerCheckpoint } from "./cost.ts";

/** One writer per unique task ID. The operator supplies a private directory. */
export function createLedgerJournal(directory: string, taskId: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(taskId)) throw new Error("Invalid journal task ID");
  const path = join(directory, `${taskId}.jsonl`);
  const descriptor = openSync(path, "wx", 0o600);
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  const parent = openSync(directory, "r");
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
  return (checkpoint: LedgerCheckpoint): void => {
    const descriptor = openSync(path, "a");
    try {
      writeFileSync(descriptor, JSON.stringify({ taskId, ...checkpoint }) + "\n");
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  };
}

/** Recover the last complete record for audit. In-flight work stays unresolved. */
export function readLedgerJournal(path: string) {
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");
  const partial = lines.pop() !== "";
  let latest: (LedgerCheckpoint & { taskId: string }) | undefined;
  for (const line of lines) latest = JSON.parse(line);
  return { latest, partial, incomplete: partial || !latest || latest.budget.unknownCalls > 0 || (latest.budget.unverifiedCalls ?? 0) > 0
    || latest.pendingRequestIds.length > 0 || latest.reservations.length > 0 };
}
