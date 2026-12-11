import { subtractBlackouts } from "./intervals.mjs";

/**
 * Find the earliest free slot `{ start, end }` of positive `duration` inside
 * `windows` minus padded `blackouts`, with `slot.start >= earliestStart`.
 * Returns `null` when `duration` is not positive/finite or no window fits.
 */
export function scheduleEarliestSlot({
  windows,
  blackouts = [],
  duration,
  earliestStart = 0,
  buffer = 0,
}) {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(earliestStart)) {
    return null;
  }
  const available = subtractBlackouts(windows, blackouts, buffer);
  for (const win of available) {
    const start = Math.max(win.start, earliestStart);
    if (win.end - win.start >= duration && start + duration <= win.end) {
      return { start, end: start + duration };
    }
  }
  return null;
}

/**
 * Partition `requests` (ordered list of `{ id, duration, earliestStart?, priority? }`)
 * greedily into non-overlapping slots while preserving remaining free windows.
 * - Processes higher `priority` first (default 0), tie-breaking by original input order.
 * - Each scheduled request blocks `[slot.start, slot.end)` from later requests
 *   without applying `buffer` between scheduled requests (only external blackouts use `buffer`).
 */
export function planBatch(windows, blackouts, requests, buffer = 0) {
  const ordered = requests.map((req, index) => ({ ...req, index })).sort((a, b) => {
    const pa = a.priority ?? 0;
    const pb = b.priority ?? 0;
    return pb - pa || a.index - b.index;
  });
  let currentBlackouts = [...(blackouts ?? [])];
  const scheduled = [];
  const unscheduled = [];
  for (const req of ordered) {
    const slot = scheduleEarliestSlot({
      windows,
      blackouts: currentBlackouts,
      duration: req.duration,
      earliestStart: req.earliestStart ?? 0,
      buffer,
    });
    if (slot) {
      scheduled.push({ id: req.id, ...slot });
      currentBlackouts.push(slot);
    } else {
      unscheduled.push(req.id);
    }
  }
  return { scheduled, unscheduled };
}
