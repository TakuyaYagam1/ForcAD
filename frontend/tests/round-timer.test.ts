import assert from "node:assert/strict";
import test from "node:test";
import { roundPosition, roundTimerSeconds } from "../src/features/view-scoreboard/model/roundTimer.ts";

test("round timer waits at the boundary until the server starts another round", () => {
  assert.equal(roundTimerSeconds(0, 60), 0);
  assert.equal(roundTimerSeconds(59, 60), 59);
  assert.equal(roundTimerSeconds(60, 60), 60);
  assert.equal(roundTimerSeconds(61, 60), 60);
  assert.equal(roundTimerSeconds(120, 60), 60);
});

test("the fill and clock use the current server duration and exclude time on pause", () => {
  const start = 1_800_000_000_000;
  const halfway = roundPosition(start + 30_000, start, 60, true, 0);
  assert.equal(halfway, 30_000);
  assert.equal(halfway / 60_000, 0.5);
  assert.equal(roundPosition(start + 30_000, start, 120, true, 0) / 120_000, 0.25);
  assert.equal(roundPosition(start + 33_500, start, 60, true, 3.5), halfway);
  assert.equal(roundPosition(start + 90_000, start, 60, false, 0), halfway);
  assert.equal(roundPosition(start - 10, start, 60, true, 0), 0);
  assert.equal(roundPosition(start + 65_000, start, 60, true, 0), 60_000);
});
