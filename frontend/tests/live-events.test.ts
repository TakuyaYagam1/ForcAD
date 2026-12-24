import assert from "node:assert/strict";
import test from "node:test";
import {
  circleTransferFromFlagEvent,
  mergeLiveEvents,
  notificationToLiveEvent,
  publicEventToLiveEvent,
  resolveEventNames,
} from "../src/entities/live-scoreboard/model/events.ts";

test("feed hydration replaces a matching live notification with its durable event", () => {
  const notification = notificationToLiveEvent(
    {
      event_id: "flag_stolen:flag:team",
      created_at: "2026-10-28T12:00:00Z",
      attacker_id: "attacker",
      victim_id: "victim",
      task_id: "task",
      flag_round: 7,
      capture_round: 9,
      generation: 1,
      attacker_delta: 12.5,
    },
  );
  const persisted = publicEventToLiveEvent({
    id: "flag_stolen:flag:team",
    kind: "flag_stolen",
    created_at: "2026-10-28T12:00:00Z",
    attacker_id: "attacker",
    attacker_name: "Red team",
    attacker_delta: 12.5,
    victim_id: "victim",
    victim_name: "Blue team",
    task_id: "task",
    task_name: "Web",
    flag_round: 7,
    capture_round: 9,
  });

  assert.ok(persisted);
  const events = mergeLiveEvents([notification], [persisted]);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.attackerName, "Red team");
  assert.equal(events[0]?.id, notification.id);
  const capture = events[0];
  assert.ok(capture);
  if (capture.kind === "admin_message") {
    assert.fail("expected a flag capture");
  }

  assert.equal(capture.flagRound, 7);
  assert.equal(capture.captureRound, 9);
});

test("durable flag captures can seed a circle transfer with stable identity", () => {
  const event = publicEventToLiveEvent({
    id: "flag_stolen:durable:team",
    kind: "flag_stolen",
    created_at: "2026-10-28T12:00:00Z",
    attacker_id: "attacker",
    victim_id: "victim",
    task_id: "task",
    flag_round: 7,
    capture_round: 9,
  });

  assert.ok(event);
  if (event.kind !== "flag_stolen") {
    assert.fail("expected a flag capture");
  }

  const transfer = circleTransferFromFlagEvent(event);
  assert.deepEqual(transfer, {
    id: "flag_stolen:durable:team",
    ts: Date.parse("2026-10-28T12:00:00Z"),
    kind: "circle_flag_transfer",
    attackerId: "attacker",
    victimId: "victim",
    taskId: "task",
  });
});

test("live notification uses names from an already loaded scoreboard", () => {
  const notification = notificationToLiveEvent({
    event_id: "flag_stolen:known:team",
    created_at: "2026-10-28T12:00:00Z",
    attacker_id: "attacker",
    victim_id: "victim",
    task_id: "task",
    flag_round: 7,
    capture_round: 9,
    generation: 1,
    attacker_delta: 12.5,
  });
  const named = resolveEventNames(
    notification,
    [
      {
        id: "attacker",
        name: "Red team"
      },
      {
        id: "victim",
        name: "Blue team"
      },
    ],
    [{
      id: "task",
      name: "Web"
    }],
  );

  assert.equal(named.kind, "flag_stolen");
  if (named.kind === "admin_message") {
    return;
  }

  assert.equal(named.attackerName, "Red team");
  assert.equal(named.victimName, "Blue team");
  assert.equal(named.taskName, "Web");
});

test("old flag events without a stored delta keep the delta absent", () => {
  const event = publicEventToLiveEvent({
    id: "flag_stolen:old:team",
    kind: "flag_stolen",
    created_at: "2026-10-28T12:00:00Z",
    attacker_id: "attacker",
    victim_id: "victim",
    task_id: "task",
    flag_round: 7,
  });

  assert.ok(event);
  assert.equal("delta" in event ? event.delta : undefined, undefined);
  if (event.kind === "admin_message") {
    assert.fail("expected a flag capture");
  }

  assert.equal(event.flagRound, 7);
  assert.equal(event.captureRound, undefined);
});

test("durable captures without their flag round are rejected", () => {
  const event = publicEventToLiveEvent({
    id: "flag_stolen:missing-flag-round:team",
    kind: "flag_stolen",
    created_at: "2026-10-28T12:00:00Z",
    attacker_id: "attacker",
    victim_id: "victim",
    task_id: "task",
    capture_round: 9,
  });

  assert.equal(event, null);
});

test("hydrating an old row keeps the live delta already received for it", () => {
  const notification = notificationToLiveEvent(
    {
      event_id: "flag_stolen:old:team",
      created_at: "2026-10-28T12:00:00Z",
      attacker_id: "attacker",
      victim_id: "victim",
      task_id: "task",
      flag_round: 7,
      capture_round: 9,
      generation: 1,
      attacker_delta: 12.5,
    },
  );
  const persisted = publicEventToLiveEvent({
    id: notification.id,
    kind: "flag_stolen",
    created_at: "2026-10-28T12:00:00Z",
    attacker_id: "attacker",
    attacker_name: "Red team",
    victim_id: "victim",
    victim_name: "Blue team",
    task_id: "task",
    task_name: "Web",
    flag_round: 7,
  });

  assert.ok(persisted);
  const [event] = mergeLiveEvents([notification], [persisted]);
  assert.equal(event?.delta, 12.5);
  assert.equal(event?.attackerName, "Red team");
  if (event?.kind === "admin_message") {
    assert.fail("expected a flag capture");
  }

  assert.equal(event?.flagRound, 7);
  assert.equal(event?.captureRound, 9);
});

test("REST delta updates independently from a known live capture round", () => {
  const notification = notificationToLiveEvent({
    event_id: "flag_stolen:hydrated:team",
    created_at: "2026-10-28T12:00:00Z",
    attacker_id: "attacker",
    victim_id: "victim",
    task_id: "task",
    flag_round: 7,
    capture_round: 9,
    generation: 1,
    attacker_delta: 12.5,
  });
  const persisted = publicEventToLiveEvent({
    id: notification.id,
    kind: "flag_stolen",
    created_at: "2026-10-28T12:00:00Z",
    attacker_id: "attacker",
    attacker_delta: 25,
    victim_id: "victim",
    task_id: "task",
    flag_round: 7,
  });

  assert.ok(persisted);
  const [event] = mergeLiveEvents([notification], [persisted]);
  assert.ok(event);
  assert.equal(event.kind, "flag_stolen");
  if (event.kind !== "flag_stolen") {
    assert.fail("expected a flag capture");
  }

  assert.equal(event.delta, 25);
  assert.equal(event.captureRound, 9);
});

test("announcement content stays a text event and shares the bounded feed", () => {
  const announcement = publicEventToLiveEvent({
    id: "admin_message:one",
    kind: "admin_message",
    created_at: "2026-10-28T12:01:00Z",
    title: "Round update",
    markdown: "**Starts soon**",
    author: "admin",
  });

  assert.ok(announcement);
  assert.equal(announcement.kind, "admin_message");
  assert.equal(announcement.markdown, "**Starts soon**");
  const events = mergeLiveEvents([], [announcement]);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.id, announcement.id);
});

test("feed merge sorts newest first and retains at most one hundred rows", () => {
  const current = Array.from({
    length: 80
  }, (_, i) => {
    return {
      id: `old-${i}`,
      ts: i,
      kind: "flag_stolen" as const,
      flagRound: 1,
      captureRound: 1,
      attackerId: "attacker",
      victimId: "victim",
      taskId: "task",
      attackerName: "attacker",
      victimName: "victim",
      taskName: "task",
    }
  });
  const incoming = Array.from({
    length: 30
  }, (_, i) => {
    return {
      id: `new-${i}`,
      ts: 100 + i,
      kind: "flag_stolen" as const,
      flagRound: 1,
      captureRound: 1,
      attackerId: "attacker",
      victimId: "victim",
      taskId: "task",
      attackerName: "attacker",
      victimName: "victim",
      taskName: "task",
    }
  });

  const events = mergeLiveEvents(current, incoming);
  assert.equal(events.length, 100);
  assert.equal(events[0]?.id, "new-29");
  assert.equal(events.at(-1)?.id, "old-10");
});
