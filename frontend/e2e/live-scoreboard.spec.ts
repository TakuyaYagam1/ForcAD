import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import type { CheckerLog } from "../src/shared/api/generated/schemas/client/checkerLog.zod";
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

async function mockScoreboard(
  page: Page,
  board: Scoreboard,
  extra: (pathname: string) => unknown,
) {
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  await page.routeWebSocket("**/api/v1/events/ws", () => {});
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/v1/client/scoreboard/": board,
      "/api/v1/client/status/": board.runtime,
      "/api/v1/client/config/": board.config,
    };
    return route.fulfill({
      json: responses[path] ?? extra(path) ?? [],
    });
  });
}

test("large totals fit on the public board and admin columns scroll together", async ({ page }) => {
  const board: Scoreboard = {
    ...scoreboard,
    tasks: [
      ...scoreboard.tasks,
      {
        id: "0199f7c0-0000-7000-8000-000000000011",
        name: "Storage",
      },
    ],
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
  await mockScoreboard(page, board, (path) => {
    if (path === "/api/v1/admin/status/") {
      return {
        status: "ok",
        username: "organizer",
        csrf_token: "local-fixture",
      };
    }
  });
  await page.setViewportSize({
    width: 911,
    height: 980,
  });
  await page.goto("/");
  const totals = page.locator(".scoreboard-table tbody .total-column");
  await expect(totals).toHaveText([/112[,\s]500/, /10[,\s]033/]);
  expect(await totals.evaluateAll((cells) => {
    return cells.every((cell) => {
      const text = document.createRange();
      text.selectNodeContents(cell.querySelector(".score-value")!);
      const textBox = text.getBoundingClientRect();
      const cellBox = cell.getBoundingClientRect();
      return textBox.left >= cellBox.left && textBox.right <= cellBox.right;
    });
  })).toBe(true);

  await page.setViewportSize({
    width: 1221,
    height: 900,
  });
  await page.goto("/admin/scoreboard");
  const scroll = page.locator(".scoreboard-page--admin .table-scroll");
  const row = scroll.locator("tbody tr").first();
  await expect(row.locator(".service-cell")).toHaveCount(2);
  expect(await scroll.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

  await page.setViewportSize({
    width: 640,
    height: 900,
  });
  const { distance, shifts } = await row.evaluate((element) => {
    const container = element.closest(".table-scroll")!;
    const cells = [...element.children];
    const leftEdges = cells.map((cell) => cell.getBoundingClientRect().left);
    container.scrollLeft = container.scrollWidth;
    return {
      distance: container.scrollLeft,
      shifts: cells.map((cell, index) => leftEdges[index]! - cell.getBoundingClientRect().left),
    };
  });
  expect(distance).toBeGreaterThan(0);
  for (const shift of shifts) {
    expect(shift).toBeCloseTo(distance);
  }

  await expect(row.locator(".service-cell").last()).toBeInViewport({
    ratio: 1,
  });
});

test("current checker verdicts update while published history stays accessible", async ({ page }) => {
  const finishedAt = "2026-01-01T00:01:02Z";
  const log = (id: number, round: number, action: string, status: number, message: string): CheckerLog => {
    return {
      id: `0199f7c0-0000-7000-8000-${String(id).padStart(12, "0")}`,
      round,
      action,
      stage: "classic",
      started_at: "2026-01-01T00:01:01Z",
      finished_at: finishedAt,
      duration_ms: 1000,
      timed_out: false,
      status,
      public_message: message,
    };
  };
  const logs = [log(1, 12, "get", 101, "Previous GET")];
  await mockScoreboard(page, scoreboard, (path) => {
    if (path === `/api/v1/client/teams/${secondTeamId}/tasks/${taskId}/logs/`) {
      return {
        team_id: secondTeamId,
        task_id: taskId,
        limit: 100,
        has_more: false,
        logs,
      };
    }

    if (path === `/api/v1/client/teams/${secondTeamId}/`) {
      return Array.from({
        length: 12,
      }, (_, index) => ({
        ...history,
        round: 12 - index,
      }));
    }
  });
  await page.setViewportSize({
    width: 320,
    height: 844,
  });
  await page.goto("/");
  await page.locator(`[data-team-id="${secondTeamId}"] .service-cell`).click();
  const dialog = page.getByRole("dialog");
  const current = dialog.getByRole("region", {
    name: "Current round 13",
  });
  await expect(current.getByText("No result yet", {
    exact: true,
  })).toHaveCount(3);
  const actionLabels = current.locator("dt");
  await expect(actionLabels).toHaveText(["CHECK (0)", "PUT (0)", "GET (0)"]);
  await expect(current).not.toContainText("Previous GET");

  logs.unshift(log(2, 13, "check", 101, "Service responds"));
  await expect(current).toContainText("Service responds");
  await expect(current.locator("time")).toHaveAttribute("datetime", finishedAt);
  await expect(actionLabels).toHaveText(["CHECK (1)", "PUT (0)", "GET (0)"]);
  logs.unshift(log(3, 13, "put", 104, "Storage refused"));
  logs.unshift(log(4, 13, "get", 102, "Flag was missing"));
  await expect(current).toContainText("104 DOWN");
  await expect(current).toContainText("102 CORRUPT");
  const list = dialog.locator(".checker-round-list");
  await expect(list.getByRole("rowheader").first()).toHaveText("Round 12");
  await expect(list.getByText("Published round history").first()).toBeInViewport({
    ratio: 1,
  });
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  logs.unshift(...Array.from({
    length: 9,
  }, (_, index) => log(5 + index, 13, "put", 101, "PUT completed")));
  await expect(actionLabels).toHaveText(["CHECK (1)", "PUT (10)", "GET (1)"]);

  await page.setViewportSize({
    width: 1280,
    height: 800,
  });
  await list.press("End");
  await expect(list.getByRole("rowheader").last()).toBeInViewport({
    ratio: 1,
  });
});

test("the public standings leave room for full fractional service scores", async ({ page }) => {
  const countries = Array.from({
    length: 20
  }, (_, index) => ({
    ...scoreboard.teams[0],
    id: `0199f7c0-0000-7000-8000-00000000${(index + 1000).toString()}`,
    name: index === 0 ? "Saint Vincent and the Grenadines" : `Participant ${index}`,
  }));
  const services = Array.from({
    length: 5
  }, (_, index) => ({
    id: `0199f7c0-0000-7000-8000-00000000${(index + 2000).toString()}`,
    name: `Service ${index + 1}`,
  }));
  const publishedBoard: Scoreboard = {
    ...scoreboard,
    teams: countries,
    tasks: services,
    state: {
      ...scoreboard.state,
      team_tasks: countries.flatMap((team) => services.map((service) => ({
        ...scoreboard.state.team_tasks[0],
        team_id: team.id,
        task_id: service.id,
        score: 2_732.84,
        stolen: 4,
        lost: 1,
      }))),
    },
  };
  await page.routeWebSocket("**/api/v1/events/ws", () => {});
  await page.route("**/api/v1/client/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/v1/client/scoreboard/": publishedBoard,
      "/api/v1/client/status/": runtime,
      "/api/v1/client/config/": scoreboard.config,
      "/api/v1/client/first-blood/": [{
        id: `flag_stolen:${services[0].id}:${countries[0].id}`,
        kind: "flag_stolen",
        created_at: "2026-10-11T12:00:00Z",
        attacker_id: countries[0].id,
        attacker_name: countries[0].name,
        victim_id: countries[1].id,
        victim_name: countries[1].name,
        task_id: services[0].id,
        task_name: services[0].name,
        flag_round: 7,
        capture_round: 9,
      }],
    };
    return route.fulfill({
      json: responses[path] ?? []
    });
  });
  await page.goto("/");
  const board = page.locator(".scoreboard-page");
  const row = board.locator("tbody tr").first();
  const firstBloodCell = row.locator(".service-cell", {
    has: page.locator(".service-first-blood")
  });
  for (const width of [1600, 1190, 390]) {
    await page.setViewportSize({
      width,
      height: 1000
    });
    if (width > 390) {
      await expect(board).not.toHaveClass(/scoreboard-page--cards/);
    } else {
      await expect(board).toHaveClass(/scoreboard-page--cards/);
    }

    const name = row.locator(".team-name");
    await expect(name).toHaveText("Saint Vincent and the Grenadines");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    expect(await name.evaluate((label) => label.scrollWidth - label.clientWidth)).toBeLessThanOrEqual(1);
    const fields = row.locator(".service-metric:nth-child(2) strong");
    await expect(fields).toHaveText(Array(5).fill("2,732.84"));
    const fit = await fields.evaluateAll((scores) => scores.map((score) => {
      const range = document.createRange();
      range.selectNodeContents(score);
      return {
        overflow: Math.max(0, score.scrollWidth - score.clientWidth),
        lines: range.getClientRects().length,
      };
    }));
    expect(fit, `Service FP at ${width}px`).toEqual(Array(5).fill({
      overflow: 0,
      lines: 1,
    }));
    const overlaps = await firstBloodCell.evaluate((cell) => {
      const badge = cell.querySelector(".service-first-blood")?.getBoundingClientRect();
      if (!badge) {
        return -1;
      }

      const items = [...cell.querySelectorAll(".service-metric > span, .service-metric > strong")];
      return items.filter((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return [...range.getClientRects()].some(
          (r) => r.left < badge.right - 1 && r.right > badge.left + 1 && r.top < badge.bottom - 1 && r.bottom > badge.top + 1,
        );
      }).length;
    });
    expect(overlaps, `First blood overlap at ${width}px`).toBe(0);
    if (width > 390) {
      const countryWidth = (await row.locator(".team-column").boundingBox())!.width;
      expect(countryWidth).toBeLessThanOrEqual(220);
    }
  }
});

test("live frames update public standings and profiles and survive a cached reconnect replay", async ({ page }) => {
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

  await page.goto("/?demo=0&preview=large");
  await expect(page.locator(".scoreboard-table tbody tr")).toHaveCount(2);
  const leadingCell = page.locator(".scoreboard-table tbody tr").first().locator(".service-cell");
  await expect(leadingCell.locator(".service-metric").nth(1).locator("strong")).toHaveText("1,000");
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
  await expect(secondCell.locator(".service-metric").nth(2).locator("strong")).toHaveText("+5/-1");
  await expect(secondCell).toHaveAttribute("aria-label", /MUMBLE/);

  const firstCell = rows.nth(1).locator(".service-cell");
  await expect(firstCell.locator(".service-metric--sla strong")).toHaveText("50%");
  await expect(firstCell.locator(".service-metric").nth(1).locator("strong")).toHaveText("600");
  await expect(firstCell.locator(".service-metric").nth(2).locator("strong")).toHaveText("+2/-1");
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
  await expect(page.locator(".stats-grid")).toContainText("2,000");
  const profileCell = page.locator(".services-grid .service-cell");
  await expect(profileCell).toHaveAttribute("aria-label", /MUMBLE/);
  await expect(profileCell.locator(".service-metric").nth(2).locator("strong")).toHaveText("+5/-1");
  expect(historyRequests).toEqual([]);
});

for (const viewport of [{
  width: 1440,
  height: 900
}, {
  width: 390,
  height: 844
}]) {
  test(`Teams animates promotions into the podium at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({
      reducedMotion: "no-preference"
    });
    const extraTeams = [3, 4, 5].map((number) => ({
      ...scoreboard.teams[0],
      id: `0199f7c0-0000-7000-8000-00000000000${number}`,
      name: `Team ${number}`,
      ip: `192.0.2.${number}`,
    }));
    const teams = [...scoreboard.teams, ...extraTeams];
    const snapshot = {
      ...scoreboard,
      teams,
      state: {
        ...scoreboard.state!,
        team_tasks: teams.map((team, index) => ({
          ...scoreboard.state!.team_tasks[0],
          team_id: team.id,
          score: 1_000 - index * 100,
        })),
      },
    };
    let socket: WebSocketRoute | undefined;
    await page.routeWebSocket("**/api/v1/events/ws", (connection) => {
      socket = connection;
    });
    await page.route("**/api/v1/client/{scoreboard,status,events}/", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({
        json: path.endsWith("/scoreboard/") ? snapshot : path.endsWith("/status/") ? runtime : [],
      });
    });

    await page.goto("/teams?demo=0");
    const promotedCard = page.locator(`[data-team-id="${teams[3].id}"]`);
    const firstCard = page.locator(`[data-team-id="${teams[0].id}"]`);
    await expect(promotedCard).toHaveAttribute("data-rank", "4");
    await expect(page.locator(".teams-roster .team-card")).toHaveCount(2);
    await promotedCard.focus();
    await expect.poll(() => Boolean(socket)).toBe(true);

    const sendFrame = (revision: number, scores: number[]) => {
      socket!.send(JSON.stringify({
        ...liveEvent,
        payload: {
          data: {
            ...liveEvent.payload.data,
            revision,
            team_tasks: teams.map((team, index) => ({
              ...liveEvent.payload.data.team_tasks[0],
              team_id: team.id,
              score: scores[index],
              checks_passed: 2,
            })),
          },
        },
      }));
    };
    const rankAnimation = (element: Element) => {
      return element.getAnimations().some((animation) => animation.id === "team-rank-move");
    };
    sendFrame(2, [500, 700, 400, 900, 100]);
    await expect(promotedCard).toHaveAttribute("data-rank", "1");
    await expect(promotedCard).toBeFocused();
    await expect.poll(() => promotedCard.evaluate(rankAnimation)).toBe(true);
    await expect.poll(() => firstCard.evaluate(rankAnimation)).toBe(true);

    await page.emulateMedia({
      reducedMotion: "reduce"
    });
    sendFrame(3, [500, 100, 400, 200, 900]);
    await expect(promotedCard).toHaveAttribute("data-rank", "4");
    await expect(promotedCard).toBeFocused();
    await expect.poll(() => promotedCard.evaluate(rankAnimation)).toBe(false);
  });
}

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

  await expect(rows.first().locator(".team-name")).toHaveText("First Team");
  await expect(rows.first().locator(".total-column")).toContainText("1,000");
  await expect(rows.first().locator(".service-cell .service-metric--sla strong")).toHaveText("100%");
  await expect(rows.first().locator(".service-cell .service-metric").nth(1).locator("strong")).toHaveText("1,000");
  await expect(rows.first().locator(".service-cell .service-metric").nth(2).locator("strong")).toHaveText("+0/-0");
  await expect(rows.nth(1).locator(".team-name")).toHaveText("Second Team");
  await expect(rows.nth(1).locator(".total-column")).toContainText("400");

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
          score: cell.team_id === secondTeamId ? 12_345.67 : 500,
          stolen: cell.team_id === secondTeamId ? 1_234 : 0,
          lost: cell.team_id === secondTeamId ? 5_678 : 0,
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
  await expect(rows.first().locator(".total-column")).toContainText("12,346");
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
  await expect(rows.first().locator(".total-column")).toContainText("12,346");
  await expect(page.locator(".header-round")).toHaveText("Round 8/60");

  await page.setViewportSize({
    width: 390,
    height: 844,
  });
  await expect(page.getByRole("heading", {
    name: "Competition management"
  })).toBeVisible();
  await expect(page.getByRole("heading", {
    name: "Published standings"
  })).toBeVisible();
  const tableRegion = page.locator(".scoreboard-page--admin .table-scroll");
  await expect.poll(() => tableRegion.evaluate((region) => region.scrollWidth - region.clientWidth)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  const publishedCell = rows.first().locator(".service-cell");
  await expect(publishedCell.locator(".service-metric strong")).toHaveText(["100%", "12,345.67", "+1,234/-5,678"]);
  expect(await publishedCell.locator(".service-metric strong").evaluateAll((metrics) => (
    metrics.every((metric) => metric.scrollWidth <= metric.clientWidth)
  ))).toBe(true);
  await publishedCell.click();
  await expect(page.getByRole("dialog", {
    name: "Vault"
  })).toBeVisible();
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
  const firstBloodFilter = page.getByRole("button", {
    name: /First Blood only/,
  });
  await firstBloodFilter.click();
  await expect(firstBloodFilter).toHaveAttribute("aria-pressed", "true");
  const pinned = page.getByRole("region", {
    name: "First Blood"
  });
  const httpCapture = pinned.locator(".event-item").filter({
    hasText: "First Team",
  });
  await expect(httpCapture).toContainText("Flag issued in round 7");
  await expect(httpCapture).toContainText("Capture credited in round 9");
  await firstBloodFilter.click();
  await expect(pinned).toHaveCount(0);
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
    has: page.locator('time[datetime="2026-10-11T12:01:00.000Z"]'),
  });
  await expect(websocketCapture.getByRole("link").first()).toHaveText("Second Team");
  await expect(websocketCapture).toContainText("Flag issued in round 7");
  await expect(websocketCapture).toContainText("Capture credited in round 9");
});
