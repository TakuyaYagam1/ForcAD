import { expect, test, type WebSocketRoute } from "@playwright/test";
import type { ParticipantTeamTaskHistory } from "../src/shared/api/generated/schemas/client/participantTeamTaskHistory.zod";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";

const firstTeamId = "0199f7c0-0000-7000-8000-000000000001";
const secondTeamId = "0199f7c0-0000-7000-8000-000000000002";
const taskId = "0199f7c0-0000-7000-8000-000000000010";

const runtime: Scoreboard["runtime"] = {
  phase: "running",
  practice: false,
  reset_pending: false,
  generation: 4,
  scheduled_start: "2026-01-01T00:00:00Z",
  can_start: false,
  can_start_practice: false,
  round: 13,
  round_start: 1_700,
  paused_at: null,
  paused_seconds: 0,
  round_time: 60,
  round_waiting: false,
  results_pending: false,
  public_board_frozen: false,
  public_board_manual_unfreeze: false,
};

const scoreboard: Scoreboard = {
  state: {
    round: 12,
    round_start: 1_640,
    team_tasks: [
      {
        team_id: firstTeamId,
        task_id: taskId,
        status: 101,
        stolen: 0,
        lost: 0,
        score: 1_000,
        checks: 8,
        checks_passed: 8,
        message: "First published cell",
      },
      {
        team_id: secondTeamId,
        task_id: taskId,
        status: 101,
        stolen: 0,
        lost: 0,
        score: 400,
        checks: 8,
        checks_passed: 8,
        message: "Second published cell",
      },
    ],
  },
  teams: [
    {
      id: firstTeamId,
      name: "First Team",
      ip: "192.0.2.1",
      kind: "player",
      highlighted: false,
      active: true,
      logo_path: "",
    },
    {
      id: secondTeamId,
      name: "Second Team",
      ip: "192.0.2.2",
      kind: "player",
      highlighted: false,
      active: true,
      logo_path: "",
    },
  ],
  tasks: [{
    id: taskId,
    name: "Vault",
  }],
  config: {
    id: 1,
    flag_lifetime: 3,
    game_hardness: 2,
    inflation: false,
    volga_attacks_mode: false,
    round_time: 60,
    rounds: 50,
    mode: "classic",
    timezone: "UTC",
    start_time: runtime.scheduled_start,
    real_round: 13,
    game_running: true,
    public_scoreboard_freeze_rounds: 0,
  },
  runtime,
};

const history: ParticipantTeamTaskHistory = {
  team_id: secondTeamId,
  task_id: taskId,
  round: 12,
  status: 101,
  stolen: 0,
  lost: 0,
  round_flags_lost: null,
  round_flags_captured: null,
  round_opponent_fp: null,
  round_fp_gained: null,
  score: 500,
  checks: 4,
  checks_passed: 2,
  timestamp: "1700000000-1",
  message: "Published round history",
};

const liveEvent = {
  type: "live_scoreboard",
  payload: {
    data: {
      generation: 4,
      round: 13,
      revision: 2,
      team_tasks: [
        {
          team_id: firstTeamId,
          task_id: taskId,
          score: 600,
          checks: 2,
          checks_passed: 1,
          stolen: 2,
          lost: 1,
          status: 104,
        },
        {
          team_id: secondTeamId,
          task_id: taskId,
          score: 2_000,
          checks: 4,
          checks_passed: 4,
          stolen: 5,
          lost: 1,
          status: 103,
        },
      ],
    },
  },
  timestamp: "2026-10-11T12:00:00Z",
};

test("five- and six-digit totals fit beside services in a narrow public table", async ({ page }) => {
  await page.setViewportSize({
    width: 911,
    height: 980,
  });
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  const secondTask = {
    id: "0199f7c0-0000-7000-8000-000000000011",
    name: "Storage",
  };
  const narrowBoard: Scoreboard = {
    ...scoreboard,
    tasks: [...scoreboard.tasks, secondTask],
    state: {
      ...scoreboard.state,
      team_tasks: [
        {
          ...scoreboard.state.team_tasks[0],
          score: 10033,
        },
        {
          ...scoreboard.state.team_tasks[1],
          score: 112500,
        },
      ],
    },
  };
  await page.routeWebSocket("**/api/v1/events/ws", () => {});
  await page.route("**/api/v1/**", (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/v1/client/scoreboard/":
        return route.fulfill({
          json: narrowBoard,
        });
      case "/api/v1/client/status/":
        return route.fulfill({
          json: runtime,
        });
      default:
        return route.abort();
    }
  });
  await page.goto("/?demo=0");

  const totals = page.locator(".scoreboard-table tbody .total-column");
  await expect(totals).toHaveText([/112\s500/, /10\s033/]);
  expect(await totals.evaluateAll((cells) => {
    return cells.map((cell) => {
      const text = document.createRange();
      text.selectNodeContents(cell.querySelector(".score-value")!);
      const textBox = text.getBoundingClientRect();
      const cellBox = cell.getBoundingClientRect();
      const serviceBox = cell.nextElementSibling!.getBoundingClientRect();
      return textBox.left >= cellBox.left && textBox.right <= serviceBox.left;
    });
  })).toEqual([true, true]);
});

test("live frames update only the public current table and survive a cached reconnect replay", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "no-preference",
  });
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });

  const sockets: WebSocketRoute[] = [];
  let cachedEvent: object | null = null;
  let connections = 0;
  const historyRequests: string[] = [];
  await page.routeWebSocket("**/api/v1/events/ws", (socket) => {
    sockets.push(socket);
    connections += 1;
    if (cachedEvent) {
      socket.send(JSON.stringify(cachedEvent));
    }
  });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/client/scoreboard/") {
      return route.fulfill({
        json: scoreboard,
      });
    }

    if (url.pathname === "/api/v1/client/status/") {
      return route.fulfill({
        json: runtime,
      });
    }

    if (url.pathname === "/api/v1/client/config/") {
      return route.fulfill({
        json: scoreboard.config,
      });
    }

    if (url.pathname === "/api/v1/client/events/") {
      return route.fulfill({
        json: [],
      });
    }

    if (url.pathname === `/api/v1/client/teams/${secondTeamId}/`) {
      historyRequests.push(url.pathname);
      return route.fulfill({
        json: [history],
      });
    }

    return route.abort();
  });

  await page.goto("/?demo=0");
  await expect(page.locator(".scoreboard-table tbody tr")).toHaveCount(2);
  await expect(page.locator(".team-name").filter({
    hasText: "First Team",
  })).toBeVisible();
  await expect.poll(() => {
    return connections
  }).toBeGreaterThan(0);

  cachedEvent = liveEvent;
  const socket = sockets.at(-1);
  if (!socket) {
    throw new Error("The public WebSocket is not connected.");
  }

  socket.send(JSON.stringify(liveEvent));

  const rows = page.locator(".scoreboard-table tbody tr");
  await expect(rows.first().locator(".team-name")).toHaveText("Second Team");
  await expect.poll(() => {
    return rows.first().evaluate((row) => {
      return row.getAnimations().some((animation) => {
        return animation.effect instanceof KeyframeEffect &&
          animation.effect.getKeyframes().some((frame) => {
            return "transform" in frame
          })
      });
    });
  }).toBe(true);
  await expect(rows.first().locator(".place-column")).toHaveText("1");
  await expect(rows.first().locator(".total-column")).toContainText("2,000");
  await expect(rows.nth(1).locator(".place-column")).toHaveText("2");
  await expect(rows.nth(1).locator(".total-column")).toContainText("300");
  const secondCell = rows.first().locator(".service-cell");
  await expect(secondCell.locator(".service-metric--sla strong")).toHaveText("100%");
  await expect(secondCell.locator(".service-metric").nth(1).locator("strong")).toHaveText("2,000");
  await expect(secondCell.locator(".service-metric").nth(2).locator("strong")).toHaveText(/^\+5\s*\/\s*-1$/);
  await expect(secondCell).toHaveAttribute("aria-label", /MUMBLE/);

  const firstCell = rows.nth(1).locator(".service-cell");
  await expect(firstCell.locator(".service-metric--sla strong")).toHaveText("50%");
  await expect(firstCell.locator(".service-metric").nth(1).locator("strong")).toHaveText("600");
  await expect(firstCell.locator(".service-metric").nth(2).locator("strong")).toHaveText(/^\+2\s*\/\s*-1$/);
  await expect(firstCell).toHaveAttribute("aria-label", /DOWN/);

  const staleEvent = {
    ...liveEvent,
    payload: {
      data: {
        ...liveEvent.payload.data,
        revision: 1,
        team_tasks: liveEvent.payload.data.team_tasks.map((cell) => {
          return {
            ...cell,
            score: 99_999,
          }
        }),
      },
    },
  };
  socket.send(JSON.stringify(staleEvent));
  await expect(rows.first().locator(".service-metric").nth(1).locator("strong")).toHaveText("2,000");

  const disconnectedSocket = socket;
  await disconnectedSocket.close({
    code: 4001,
    reason: "Reconnect coverage",
  });
  await expect.poll(() => {
    return connections
  }).toBeGreaterThan(1);
  await expect(rows.first().locator(".team-name")).toHaveText("Second Team");
  await expect(rows.first().locator(".service-metric").nth(1).locator("strong")).toHaveText("2,000");

  await rows.first().locator(".team-identity").click();
  await expect(page.getByRole("heading", {
    name: "Second Team",
    exact: true,
  })).toBeVisible();
  await expect(page.locator(".history-table tbody tr").first().locator(".total-column")).toHaveText("250");
  expect(historyRequests).toEqual([`/api/v1/client/teams/${secondTeamId}/`]);
});

test("admin scoreboard fits two services and scrolls the whole row on smaller screens", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  const secondTask = {
    id: "0199f7c0-0000-7000-8000-000000000011",
    name: "Storage",
  };
  const adminBoard: Scoreboard = {
    ...scoreboard,
    tasks: [...scoreboard.tasks, secondTask],
  };
  await page.routeWebSocket("**/api/v1/events/ws", () => {});
  await page.route("**/api/v1/**", (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/v1/client/scoreboard/":
        return route.fulfill({
          json: adminBoard,
        });
      case "/api/v1/client/status/":
        return route.fulfill({
          json: runtime,
        });
      case "/api/v1/admin/status/":
        return route.fulfill({
          json: {
            status: "ok",
            username: "organizer",
            csrf_token: "local-fixture",
          },
        });
      default:
        return route.abort();
    }
  });
  await page.goto("/admin/scoreboard?demo=0");

  const table = page.locator(".scoreboard-page--admin .table-scroll");
  const row = table.locator("tbody tr").first();
  const lastService = row.locator(".service-cell").last();
  await expect(row.locator(".service-cell")).toHaveCount(2);
  for (const width of [1568, 1221]) {
    await page.setViewportSize({
      width,
      height: 900,
    });
    expect(await table.evaluate((element) => {
      return element.scrollWidth - element.clientWidth;
    })).toBeLessThanOrEqual(1);
    await expect(lastService).toBeInViewport({
      ratio: 1,
    });
  }

  await page.setViewportSize({
    width: 850,
    height: 900,
  });
  const columnShifts = await row.evaluate((element) => {
    const scroll = element.closest(".table-scroll")!;
    const cells = [...element.children];
    const leftEdges = cells.map((cell) => {
      return cell.getBoundingClientRect().left;
    });
    scroll.scrollLeft = scroll.scrollWidth;
    return {
      distance: scroll.scrollLeft,
      shifts: cells.map((cell, index) => {
        return leftEdges[index]! - cell.getBoundingClientRect().left;
      }),
    };
  });
  expect(columnShifts.distance).toBeGreaterThan(0);
  for (const shift of columnShifts.shifts) {
    expect(shift).toBeCloseTo(columnShifts.distance);
  }

  await expect(lastService).toBeInViewport({
    ratio: 1,
  });
  expect(await page.evaluate(() => {
    return document.documentElement.scrollWidth - document.documentElement.clientWidth;
  })).toBeLessThanOrEqual(1);
});

test("admin scoreboard uses published snapshots and ignores obsolete ones after rollback", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });
  const sockets: WebSocketRoute[] = [];

  await page.routeWebSocket("**/api/v1/events/ws", (socket) => {
    sockets.push(socket);
  });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/client/scoreboard/") {
      return route.fulfill({
        json: scoreboard
      });
    }

    if (url.pathname === "/api/v1/client/status/") {
      return route.fulfill({
        json: runtime
      });
    }

    if (url.pathname === "/api/v1/client/config/") {
      return route.fulfill({
        json: scoreboard.config
      });
    }

    if (url.pathname === "/api/v1/client/events/") {
      return route.fulfill({
        json: []
      });
    }

    if (url.pathname === "/api/v1/admin/status/") {
      return route.fulfill({
        json: {
          status: "ok",
          username: "organizer",
          csrf_token: "local-fixture",
        },
      });
    }

    return route.abort();
  });

  await page.goto("/admin/scoreboard?demo=0");
  const rows = page.locator(".scoreboard-table tbody tr");
  await expect(rows).toHaveCount(2);
  await expect.poll(() => {
    return sockets.length
  }).toBeGreaterThan(0);

  const socket = sockets.at(-1);
  if (!socket) {
    throw new Error("The admin WebSocket is not connected.");
  }

  socket.send(JSON.stringify(liveEvent));
  await page.evaluate(async () => {
    for (let i = 0; i < 2; i += 1) {
      await new Promise(requestAnimationFrame);
    }
  });

  await expect(rows.first().locator(".team-name")).toHaveText("Second Team");
  await expect(rows.first().locator(".total-column")).toContainText("2,000");
  await expect(rows.first().locator(".service-cell .service-metric--sla strong")).toHaveText("100%");
  await expect(rows.first().locator(".service-cell .service-metric").nth(1).locator("strong")).toHaveText("2,000");
  await expect(rows.first().locator(".service-cell .service-metric").nth(2).locator("strong")).toHaveText(/^\+5\s*\/\s*-1$/);
  await expect(rows.nth(1).locator(".team-name")).toHaveText("First Team");
  await expect(rows.nth(1).locator(".total-column")).toContainText("600");

  const publishSnapshot = (board: Scoreboard) => {
    socket.send(JSON.stringify({
      type: "init_scoreboard",
      payload: {
        data: board
      },
      timestamp: "2026-10-11T12:00:00Z",
    }));
  };
  const rewound: Scoreboard = {
    ...scoreboard,
    state: {
      ...scoreboard.state,
      round: 8,
      team_tasks: scoreboard.state.team_tasks.map((cell) => {
        return {
          ...cell,
          score: cell.team_id === secondTeamId ? 900 : 500,
        };
      }),
    },
    config: {
      ...scoreboard.config,
      real_round: 8,
      rounds: 60,
    },
    runtime: {
      ...runtime,
      round: 8,
      generation: runtime.generation + 1,
      phase: "paused",
      paused_at: 1_720,
    },
  };

  publishSnapshot(rewound);
  await expect(rows.first().locator(".team-name")).toHaveText("Second Team");
  await expect(rows.first().locator(".total-column")).toContainText("900");
  await expect(page.locator(".header-round")).toHaveText("Round 8/60");

  publishSnapshot(scoreboard);
  const staleHTTP = page.waitForResponse("**/api/v1/client/scoreboard/");
  await socket.close({
    code: 4001,
    reason: "Stale replica coverage"
  });
  await staleHTTP;
  await page.evaluate(async () => {
    for (let i = 0; i < 2; i += 1) {
      await new Promise<number>(requestAnimationFrame);
    }
  });
  await expect(rows.first().locator(".team-name")).toHaveText("Second Team");
  await expect(rows.first().locator(".total-column")).toContainText("900");
  await expect(page.locator(".header-round")).toHaveText("Round 8/60");
});

test("event views distinguish issue round from acceptance round across HTTP and WebSocket", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });

  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket("**/api/v1/events/ws", (socket) => {
    sockets.push(socket);
  });
  const firstBloodEvent = {
    id: `flag_stolen:${taskId}:${firstTeamId}`,
    kind: "flag_stolen",
    created_at: "2026-10-11T12:00:00Z",
    attacker_id: firstTeamId,
    attacker_name: "First Team",
    attacker_delta: 125,
    victim_id: secondTeamId,
    victim_name: "Second Team",
    task_id: taskId,
    task_name: "Vault",
    flag_round: 7,
    capture_round: 9,
  };
  const archivedEvent = {
    id: `flag_stolen:${taskId}:${secondTeamId}:archive`,
    kind: "flag_stolen",
    created_at: "2026-10-11T11:59:00Z",
    attacker_id: secondTeamId,
    attacker_name: "Second Team",
    attacker_delta: 25,
    victim_id: firstTeamId,
    victim_name: "First Team",
    task_id: taskId,
    task_name: "Vault",
    flag_round: 6,
  };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/client/scoreboard/") {
      return route.fulfill({
        json: scoreboard
      });
    }

    if (url.pathname === "/api/v1/client/status/") {
      return route.fulfill({
        json: runtime
      });
    }

    if (url.pathname === "/api/v1/client/config/") {
      return route.fulfill({
        json: scoreboard.config
      });
    }

    if (url.pathname === "/api/v1/client/events/") {
      return route.fulfill({
        json: [firstBloodEvent, archivedEvent]
      });
    }

    if (url.pathname === "/api/v1/client/first-blood/") {
      return route.fulfill({
        json: [firstBloodEvent]
      });
    }

    return route.abort();
  });

  await page.goto("/live?demo=0");
  const pinned = page.getByRole("region", {
    name: "First Blood"
  });
  const httpCapture = pinned.locator(".event-item").filter({
    hasText: "First Team",
  });
  await expect(httpCapture).toContainText("Flag issued in round 7");
  await expect(httpCapture).toContainText("Capture credited in round 9");
  const recent = page.getByRole("region", {
    name: "Recent competition events",
  });
  const archivedCapture = recent.locator(".event-item").filter({
    hasText: "Capture round unavailable",
  });
  await expect(archivedCapture).toContainText("Second Team");
  await expect(archivedCapture).toContainText("Flag issued in round 6");

  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  const socket = sockets.at(-1);
  if (!socket) {
    throw new Error("The live events WebSocket is not connected.");
  }

  socket.send(JSON.stringify({
    type: "flag_stolen",
    payload: {
      data: {
        attacker_id: secondTeamId,
        victim_id: firstTeamId,
        task_id: taskId,
        flag_round: 7,
        capture_round: 9,
        attacker_delta: 125,
        generation: 4,
        event_id: `flag_stolen:${taskId}:${secondTeamId}`,
        created_at: "2026-10-11T12:01:00Z",
      },
    },
    timestamp: "2026-10-11T12:01:00Z",
  }));
  const websocketCapture = recent.locator(".event-item").filter({
    hasText: "Second Team",
  }).filter({
    hasText: "Capture credited in round 9",
  });
  await expect(websocketCapture).toContainText("Flag issued in round 7");
  await expect(websocketCapture).toContainText("Capture credited in round 9");
});
