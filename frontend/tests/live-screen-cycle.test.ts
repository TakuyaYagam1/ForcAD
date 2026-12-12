import assert from "node:assert/strict";
import test from "node:test";
import { teamIndexForFilm } from "../src/pages/live-screen/model/screenCycle.ts";
import { G } from "../src/pages/live-screen/renderer/shared.js";
import "../src/pages/live-screen/renderer/brand.js";

test("film rotation covers every team and service before repeating", () => {
  for (const teams of [1, 4, 20, 21, 22, 25]) {
    for (const services of [1, 4, 5, 6]) {
      const count = teams * services;
      const pairs = new Set<string>();
      for (let slot = 0; slot < count; slot++) {
        const team = teamIndexForFilm(2n, slot, teams, services);
        assert.ok(team >= 0 && team < teams);
        pairs.add(`${team}:${slot % services}`);
      }
      assert.equal(pairs.size, count);
      assert.equal(teamIndexForFilm(2n, count, teams, services), 1 % teams);
    }
  }
});

test("round clock settles at the start, on pause and when waiting for a new round", () => {
  for (const [remaining, paused, expected] of [
    [60, false, "01:00"], [59.9, false, "01:00"], [29.95, true, "00:30"], [0, false, "00:00"],
  ] as const) {
    assert.deepEqual(G.timerRoll(remaining, 60, paused), {
      cur: expected,
      prev: expected,
      k: 1
    });
  }
  const tick = G.timerRoll(29.9, 60);
  assert.equal(tick.prev, "00:31");
  assert.equal(tick.cur, "00:30");
  assert.ok(tick.k > 0 && tick.k < 1);
});
