/**
 * Validate and coalesce half-open `[start, end)` integer intervals without mutating input.
 * - Rejects non-finite or `end <= start` intervals (ignores empty/invalid windows).
 * - Sorts ascending by `start`, then `end`.
 * - Merges overlapping or adjacent (`next.start <= current.end`) intervals.
 */
export function mergeWindows(windows) {
  const valid = windows
    .filter((w) => w && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start)
    .map((w) => ({ start: w.start, end: w.end }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  if (!valid.length) return [];
  const merged = [valid[0]];
  for (let i = 1; i < valid.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = valid[i];
    if (curr.start < prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

/**
 * Subtract `blackouts` (with optional symmetric `buffer >= 0` padding around each blackout)
 * from `windows`, returning sorted, merged half-open `[start, end)` intervals.
 * - Each valid blackout `[b.start, b.end)` expands to `[b.start - buffer, b.end + buffer)`.
 * - Does not mutate inputs.
 */
export function subtractBlackouts(windows, blackouts, buffer = 0) {
  const pad = Number.isFinite(buffer) && buffer > 0 ? buffer : 0;
  let remaining = mergeWindows(windows);
  const blocked = mergeWindows(
    (blackouts ?? []).map((b) => (
      b && Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start
        ? { start: b.start - pad, end: b.end + pad }
        : b
    )),
  );
  for (const cut of blocked) {
    const next = [];
    for (const win of remaining) {
      if (cut.end <= win.start || cut.start >= win.end) {
        next.push(win);
        continue;
      }
      if (cut.start > win.start) {
        next.push({ start: win.start, end: cut.start });
      }
      if (cut.start <= win.start && cut.end < win.end) {
        next.push({ start: cut.end, end: win.end });
      }
    }
    remaining = next;
  }
  return remaining;
}
