import assert from "node:assert/strict";
import test from "node:test";
import { FirstBloodQueue } from "../src/pages/live-screen/model/firstBloodQueue.ts";
import type { FlagLiveEvent } from "../src/entities/live-scoreboard/model/events.ts";

function capture(id: string, ts: number): FlagLiveEvent {
  return {
    id,
    ts,
    kind: "flag_stolen",
    attackerId: "a",
    attackerName: "A",
    victimId: "b",
    victimName: "B",
    taskId: id,
    taskName: id,
    flagRound: 1,
  };
}

test("first blood ignores initial history and shows a six-second-late capture once", () => {
  const queue = new FirstBloodQueue();
  const old = capture("old", 500);
  const fresh = capture("new", 2000);
  assert.deepEqual(queue.update(1, undefined, 0), []);
  assert.deepEqual(queue.update(1, [old], 1), []);
  assert.deepEqual(queue.update(1, [old, fresh], 8), [{
    event: fresh,
    start: 8,
  }]);
  assert.equal(queue.update(1, undefined, 11)[0].start, 8);
  assert.deepEqual(queue.update(1, [fresh], 12), []);
  assert.deepEqual(queue.update(1, [old, fresh], 13), []);
});

test("batches are ordered, deduplicated and appended without overlapping across polls", () => {
  const queue = new FirstBloodQueue();
  const first = capture("first", 1000);
  const second = capture("second", 2000);
  const third = capture("third", 3000);
  queue.update(1, [], 0);
  queue.update(1, [second, first, first], 10);
  const pending = queue.update(1, [second, third], 11);
  assert.deepEqual(pending.map(item => item.event.id), ["first", "second", "third"]);
  assert.deepEqual(pending.map(item => item.start), [10, 13.4, 16.8]);
  assert.equal(queue.update(1, [], 13.4)[0].event.id, "second");
  assert.deepEqual(queue.update(2, undefined, 14), []);
  assert.deepEqual(queue.update(2, [second], 15), []);
  assert.deepEqual(queue.update(2, [second, first], 16), [{
    event: first,
    start: 16,
  }]);
});
