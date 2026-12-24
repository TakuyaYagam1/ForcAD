import assert from "node:assert/strict";
import test from "node:test";
import { parseRealtimeEvent } from "../src/shared/api/realtime.ts";
import { EventSocket, eventStreamUrl } from "../src/shared/lib/eventSocket.ts";

type TestEvent = "open" | "message" | "error" | "close";

class FakeSocket {
  private readonly listeners = new Map<TestEvent, Set<(event: unknown) => void>>();
  closed = false;

  addEventListener(type: string, listener: (event: unknown) => void) {
    const event = type as TestEvent;
    const handlers = this.listeners.get(event) ?? new Set();
    handlers.add(listener);
    this.listeners.set(event, handlers);
  }

  fire(type: TestEvent, event: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  close() {
    this.closed = true;
    this.fire("close");
  }
}

test("event stream URL uses the native WebSocket scheme and endpoint", () => {
  assert.equal(
    eventStreamUrl("https://game.example"),
    "wss://game.example/api/v1/events/ws",
  );
  assert.equal(
    eventStreamUrl("http://localhost:5173"),
    "ws://localhost:5173/api/v1/events/ws",
  );
});

test("parses sanitized circle flag transfers without exposing score details", () => {
  const attacker = "00000000-0000-4000-8000-000000000001";
  const victim = "00000000-0000-4000-8000-000000000002";
  const valid = parseRealtimeEvent(JSON.stringify({
    type: "circle_flag_transfer",
    payload: {
      data: {
        attacker_id: attacker,
        victim_id: victim,
        task_id: "00000000-0000-4000-8000-000000000003",
      },
    },
    timestamp: "2026-12-24T00:00:00Z",
  }));
  assert.equal(valid?.type, "circle_flag_transfer");
  assert.equal(parseRealtimeEvent(JSON.stringify({
    type: "circle_flag_transfer",
    payload: {
      data: {
        attacker_id: attacker,
        victim_id: victim,
        delta: 100,
      },
    },
    timestamp: "2026-12-24T00:00:00Z",
  })), null);
});

test("event facade dispatches validated payloads and supports off", () => {
  const sockets: FakeSocket[] = [];
  const socket = new EventSocket({
    url: "ws://localhost/api/v1/events/ws",
    parseMessage: parseRealtimeEvent,
    createSocket: () => {
      const created = new FakeSocket();
      sockets.push(created);
      return created as unknown as WebSocket;
    },
    schedule: (() => {
      return 1
    }) as typeof setTimeout,
    cancel: (() => {}) as typeof clearTimeout,
  });
  const received: unknown[] = [];
  const onFlag = (payload: unknown) => {
    return received.push(payload)
  };
  socket.on("flag_stolen", onFlag).connect();
  sockets[0]!.fire("open");
  assert.equal(socket.connected, true);

  const event = {
    type: "flag_stolen",
    payload: {
      data: {
        attacker_id: "0199f7c0-0000-7000-8000-000000000003",
        victim_id: "0199f7c0-0000-7000-8000-000000000007",
        task_id: "0199f7c0-0000-7000-8000-000000000008",
        flag_round: 7,
        capture_round: 9,
        attacker_delta: 125,
        generation: 4,
        event_id: "flag_stolen:0199f7c0-0000-7000-8000-000000000009:0199f7c0-0000-7000-8000-000000000003",
        created_at: "2026-10-11T12:00:00Z",
      },
    },
    timestamp: "2026-10-11T12:00:00Z",
  };
  sockets[0]!.fire("message", {
    data: JSON.stringify(event)
  });
  assert.deepEqual(received, [event.payload]);

  socket.off("flag_stolen", onFlag);
  sockets[0]!.fire("message", {
    data: JSON.stringify(event)
  });
  assert.equal(received.length, 1);
  socket.disconnect();
  assert.equal(sockets[0]!.closed, true);
  assert.equal(socket.connected, false);
});

test("event facade dispatches live scoreboard frames", () => {
  const sockets: FakeSocket[] = [];
  const socket = new EventSocket({
    url: "ws://localhost/events",
    parseMessage: parseRealtimeEvent,
    createSocket: (() => {
      const fake = new FakeSocket();
      sockets.push(fake);
      return fake as unknown as WebSocket;
    }),
    random: () => {
      return 0.5
    },
  });
  const received: unknown[] = [];
  const payload = {
    data: {
      generation: 4,
      round: 13,
      revision: 1,
      team_tasks: [{
        team_id: "0199f7c0-0000-7000-8000-000000000003",
        task_id: "0199f7c0-0000-7000-8000-000000000008",
        score: 10,
        checks: 2,
        checks_passed: 1,
        stolen: 2,
        lost: 1,
        status: 102,
      }],
    },
  };

  socket.on("live_scoreboard", (event) => {
    received.push(event)
  }).connect();
  sockets[0]!.fire("open");
  sockets[0]!.fire("message", {
    data: JSON.stringify({
      type: "live_scoreboard",
      payload,
      timestamp: "2026-10-11T12:00:00Z",
    }),
  });

  assert.deepEqual(received, [payload]);
  socket.disconnect();
});

test("event facade dispatches public announcements", () => {
  const sockets: FakeSocket[] = [];
  const socket = new EventSocket({
    url: "ws://localhost/api/v1/events/ws",
    parseMessage: parseRealtimeEvent,
    createSocket: () => {
      const created = new FakeSocket();
      sockets.push(created);
      return created as unknown as WebSocket;
    },
    schedule: (() => {
      return 1
    }) as typeof setTimeout,
    cancel: (() => {}) as typeof clearTimeout,
  });
  const received: unknown[] = [];
  socket.on("admin_message", (payload) => {
    return received.push(payload)
  });
  socket.connect();
  sockets[0]!.fire("open");
  const announcement = {
    type: "admin_message",
    payload: {
      data: {
        id: "admin_message:01912345-6789-7000-8000-000000000001",
        kind: "admin_message",
        created_at: "2026-10-28T12:00:00Z",
        title: "Round update",
        markdown: "Starts soon.",
        author: "admin",
      },
    },
    timestamp: "2026-10-28T12:00:00Z",
  };
  sockets[0]!.fire("message", {
    data: JSON.stringify(announcement)
  });
  assert.deepEqual(received, [announcement.payload]);
  socket.disconnect();
});

test("reconnect uses jitter and resynchronizes the full scoreboard", async () => {
  const sockets: FakeSocket[] = [];
  let scheduled: {
    callback: () => void;
    delay: number
  } | undefined;
  let cancelled = false;
  const scoreboard = {
    teams: [{
      id: "0199f7c0-0000-7000-8000-000000000003"
    }],
    state: {
      round: 12
    },
  };
  const socket = new EventSocket({
    url: "ws://localhost/api/v1/events/ws",
    parseMessage: parseRealtimeEvent,
    resync: async () => {
      return scoreboard
    },
    createSocket: () => {
      const created = new FakeSocket();
      sockets.push(created);
      return created as unknown as WebSocket;
    },
    schedule: ((callback: TimerHandler, delay = 0) => {
      scheduled = {
        callback: callback as () => void,
        delay
      };
      return 1;
    }) as typeof setTimeout,
    cancel: (() => {
      cancelled = true;
    }) as typeof clearTimeout,
    random: () => {
      return 0.4
    },
    initialDelayMs: 500,
    maximumDelayMs: 2000,
  });
  const snapshots: unknown[] = [];
  socket.on("init_scoreboard", (payload) => {
    return snapshots.push(payload)
  });
  socket.connect();
  sockets[0]!.fire("open");
  sockets[0]!.fire("close");

  assert.equal(scheduled?.delay, 450);
  scheduled?.callback();
  assert.equal(sockets.length, 2);
  sockets[1]!.fire("open");
  await Promise.resolve();

  assert.deepEqual(snapshots, [{
    data: scoreboard
  }]);
  sockets[1]!.fire("close");
  socket.disconnect();
  assert.equal(cancelled, true);
});
