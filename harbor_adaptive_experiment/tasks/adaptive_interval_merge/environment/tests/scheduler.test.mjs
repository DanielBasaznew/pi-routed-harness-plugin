import assert from "node:assert/strict";
import test from "node:test";
import { mergeWindows, subtractBlackouts } from "../app/intervals.mjs";
import { planBatch, scheduleEarliestSlot } from "../app/planner.mjs";

test("mergeWindows coalesces overlapping and touching half-open intervals", () => {
  const input = [{ start: 10, end: 15 }, { start: 0, end: 10 }, { start: 20, end: 25 }, { start: 12, end: 18 }];
  const result = mergeWindows(input);
  assert.deepEqual(result, [
    { start: 0, end: 18 },
    { start: 20, end: 25 },
  ]);
  assert.equal(input.length, 4);
});

test("subtractBlackouts splits an available window around an interior padded blackout", () => {
  const available = subtractBlackouts(
    [{ start: 0, end: 100 }],
    [{ start: 30, end: 50 }],
    5,
  );
  assert.deepEqual(available, [
    { start: 0, end: 25 },
    { start: 55, end: 100 },
  ]);
});

test("scheduleEarliestSlot handles exact fit, earliestStart, and zero duration", () => {
  assert.equal(scheduleEarliestSlot({ windows: [{ start: 0, end: 10 }], duration: 0 }), null);
  assert.deepEqual(
    scheduleEarliestSlot({
      windows: [{ start: 0, end: 30 }, { start: 40, end: 70 }],
      blackouts: [{ start: 10, end: 20 }],
      duration: 20,
      earliestStart: 5,
    }),
    { start: 40, end: 60 },
  );
});

test("planBatch packs requests contiguously without padding already-scheduled slots", () => {
  const result = planBatch(
    [{ start: 0, end: 50 }],
    [{ start: 20, end: 25 }],
    [
      { id: "low", duration: 10, priority: 1 },
      { id: "high-1", duration: 8, priority: 10 },
      { id: "high-2", duration: 7, priority: 10 },
    ],
    5,
  );
  assert.deepEqual(result, {
    scheduled: [
      { id: "high-1", start: 0, end: 8 },
      { id: "high-2", start: 8, end: 15 },
      { id: "low", start: 30, end: 40 },
    ],
    unscheduled: [],
  });
});
