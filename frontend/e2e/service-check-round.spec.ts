import { expect, test, type WebSocketRoute } from "@playwright/test";
import type { CheckerLog } from "../src/shared/api/generated/schemas/client/checkerLog.zod";
import type { ParticipantTeamTaskHistory } from "../src/shared/api/generated/schemas/client/participantTeamTaskHistory.zod";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";
import { createE2EContext } from "./support";

const teamId = "0199f7c0-0000-7000-8000-000000000001";
const taskId = "0199f7c0-0000-7000-8000-000000000099";
const otherTaskId = "0199f7c0-0000-7000-8000-000000000098";

const runtime: Scoreboard["runtime"] = {
  phase: "running",
  practice: false,
  reset_pending: false,
  generation: 4,
  scheduled_start: "2026-01-01T00:00:00Z",
  can_start: false,
  can_start_practice: false,
  round: 13,
  round_start: 1720,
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
    round_start: 1660,
    team_tasks: [
      {
        team_id: teamId,
        task_id: taskId,
        status: 101,
        stolen: 0,
        lost: 0,
        score: 1000,
        checks: 8,
        checks_passed: 8,
        message: "Current state text should not be repeated",
      },
    ],
  },
  teams: [
    {
      id: teamId,
      name: "Round Test Team",
      ip: "192.0.2.1",
      kind: "player",
      highlighted: false,
      active: true,
      logo_path: "",
    },
  ],
  tasks: [
    {
      id: taskId,
      name: "Vault",
    },
  ],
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

function historyEntry(
  round: number,
  status: number,
  message: string | null,
  timestamp: string,
  entryTaskId = taskId,
): ParticipantTeamTaskHistory {
  return {
    team_id: teamId,
    task_id: entryTaskId,
    round,
    status,
    stolen: 0,
    lost: 0,
    round_fp_gained: null,
    round_flags_captured: null,
    round_flags_lost: null,
    round_opponent_fp: null,
    score: 1000,
    checks: 8,
    checks_passed: 8,
    timestamp,
    message,
  };
}

const history: ParticipantTeamTaskHistory[] = [
  historyEntry(5, 101, "  ", "500-1"),
  historyEntry(13, 101, "Future published round should be hidden", "1720-1"),
  {
    ...historyEntry(12, 101, "Публичный текст раунда 12", "1201-1"),
    lost: 73,
    round_fp_gained: 37.5,
    round_flags_captured: 3,
    round_flags_lost: 2,
    round_opponent_fp: null,
    round_attackers: [
      {
        team_id: "0199f7c0-0000-7000-8000-000000000002",
        name: "Second Team",
        flags: 1,
        fp: 17.25,
      },
      {
        team_id: "0199f7c0-0000-7000-8000-000000000003",
        name: "Third Team",
        flags: 1,
        fp: null,
      },
    ],
  },
  historyEntry(2, 104, "Connection refused", "200-1"),
  historyEntry(12, 104, "Older duplicate should be hidden", "1200-1"),
  historyEntry(10, 999, "Unknown status stays neutral", "1000-1"),
  historyEntry(8, 102, "Round 8 is CORRUPT", "800-1"),
  historyEntry(11, -1, null, "1100-1"),
  {
    ...historyEntry(4, 104, null, "400-1"),
    round_fp_gained: 0,
    round_flags_captured: 0,
    round_flags_lost: 0,
    round_opponent_fp: 0,
  },
  historyEntry(9, 104, "Round 9 is DOWN", "900-1"),
  historyEntry(1, 101, "First published result", "100-1"),
  historyEntry(7, 103, "Round 7 is MUMBLE", "700-1"),
  historyEntry(6, 110, "Round 6 checker failed", "600-1"),
  historyEntry(3, 101, "Round 3 is UP", "300-1"),
  historyEntry(
    12,
    104,
    "Other service should be hidden",
    "1202-1",
    otherTaskId,
  ),
];

test("a demo event updates every service and records both sides of each capture", async ({
  page,
}) => {
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  await page.goto("/?demo=1");
  const cells = page.locator(".scoreboard-table tbody .service-cell");
  await expect(cells).toHaveCount(20 * 5);
  const counter = page.locator(".header-round");
  const initialCounter = await counter.innerText();
  const [round] = initialCounter.split("/");
  const readCells = () => {
    return cells.evaluateAll((elements) => {
      return elements.map((cell) => {
        const name = cell.getAttribute("aria-label")?.split(":")[0];
        const color = getComputedStyle(cell).backgroundColor;
        const metrics = [...cell.querySelectorAll("strong")].map((metric) => {
          return metric.textContent;
        });
        return [name, [color, ...metrics]] as const;
      });
    });
  };
  const before = new Map(await readCells());
  expect(before.size).toBe(20 * 5);
  await page
    .getByRole("button", {
      name: "Новое событие",
      exact: true,
    })
    .click();
  await expect(counter).not.toHaveText(initialCounter);
  const after = new Map(await readCells());
  expect(after.size).toBe(before.size);
  for (const [name, [color, sla, fp, flags]] of before) {
    expect(after.get(name)?.[0]).not.toBe(color);
    expect(after.get(name)?.[1]).not.toBe(sla);
    expect(after.get(name)?.[2]).not.toBe(fp);
    expect(after.get(name)?.[3]).not.toBe(flags);
  }
  await page
    .getByRole("button", {
      name: /Byteforge · Vault/,
    })
    .click();
  const row = page.getByRole("dialog").getByRole("row").nth(1);
  const metrics = row.locator(".checker-round-metric");
  await expect(row.getByRole("rowheader")).toHaveText(round);
  await expect(metrics.nth(1)).toHaveText("1");
  const earned = await metrics.first().innerText();
  expect(earned).toMatch(/[1-9]/);
  await expect(metrics.nth(3)).toHaveText("1");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", {
      name: /Northstar · Vault/,
    })
    .click();
  await expect(row.getByRole("rowheader")).toHaveText(round);
  await expect(metrics.nth(1)).toHaveText("1");
  await expect(metrics.nth(2)).toHaveText(earned);
  await expect(metrics.nth(3)).toHaveText("1");
  const toggle = row.getByRole("button", {
    name: round,
    exact: true,
  });
  const breakdown = page.getByRole("region", {
    name: "Команды, укравшие ваши флаги",
  });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    breakdown.getByText("Byteforge", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(breakdown.getByText("Флаги: 1")).toBeVisible();
  await expect(breakdown.getByText(`FP: ${earned}`)).toBeVisible();
  await toggle.click();
  await expect(breakdown).toHaveCount(0);
});

test("the checker message column stays aligned across service statuses", async ({
  page,
}) => {
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  await page.goto("/?demo=1");
  const dialog = page.getByRole("dialog");
  const offsets: number[] = [];
  for (const team of ["Northstar", "Stackline", "Null Route", "Kernel Club"]) {
    await page
      .getByRole("button", {
        name: new RegExp(`${team} · Market`),
      })
      .click();
    const message = dialog.locator(".checker-round-list")
      .getByText("OK", {
        exact: true,
      })
      .first();
    await expect(message).toBeVisible();
    const offset = await message.evaluate((label) => {
      return (
        label.getBoundingClientRect().left -
        label.closest("tr")!.getBoundingClientRect().left
      );
    });
    offsets.push(offset);
    await page.keyboard.press("Escape");
  }
  expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThan(1);
});

test("desktop capture headers fit on one line and align with their values", async ({
  page,
}) => {
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  await page.goto("/?demo=1");
  await page
    .getByRole("button", {
      name: /Kernel Club · Market/,
    })
    .click();
  const dialog = page.getByRole("dialog");
  const history = dialog.getByRole("table");
  await expect(history.getByRole("rowheader").first()).toBeVisible();

  for (const width of [1280, 1440]) {
    await page.setViewportSize({
      width,
      height: 800,
    });
    for (const name of ["+FP", "+FLAGS", "-FP", "-FLAG"]) {
      const header = history.getByRole("columnheader", {
        name,
        exact: true,
      });
      await header.scrollIntoViewIfNeeded();
      await expect(header).toBeInViewport({
        ratio: 1,
      });
      const lines = await header.evaluate((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getClientRects().length;
      });
      expect(lines).toBe(1);
    }
    const geometry = await history.evaluate((table) => {
      if (!(table instanceof HTMLTableElement)) {
        throw new Error("Expected round history table");
      }

      const viewport = table.parentElement!;
      viewport.scrollLeft = viewport.scrollWidth;
      const rail = viewport.getBoundingClientRect().left + viewport.clientWidth;
      const range = document.createRange();
      const bounds = (cell: HTMLTableCellElement) => {
        range.selectNodeContents(cell);
        return range.getBoundingClientRect();
      };
      const rows = Array.from(table.rows);
      const columns = [3, 4, 5, 6];
      return {
        clearance: Math.min(
          ...rows.map((row) => {
            return rail - bounds(row.cells[6]).right;
          }),
        ),
        alignment: Math.max(
          ...rows.flatMap((row) => {
            return columns.map((i) => {
              const cell = row.cells[i];
              const box = cell.getBoundingClientRect();
              const text = bounds(cell);
              return Math.abs(
                (text.left + text.right - box.left - box.right) / 2,
              );
            });
          }),
        ),
      };
    });
    expect(geometry.clearance).toBeGreaterThanOrEqual(16);
    expect(geometry.alignment).toBeLessThan(1);
    const fits = await dialog.evaluate((el) => {
      return (
        el.scrollWidth <= el.clientWidth &&
        document.documentElement.scrollWidth <= innerWidth
      );
    });
    expect(fits).toBe(true);
  }
});

for (const [width, language] of [
  [320, "ru"],
  [390, "en"],
] as const) {
  test(`each round fits across a ${width}px phone in ${language} without sideways scrolling`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width,
      height: 844,
    });
    await page.addInitScript((lang) => {
      localStorage.setItem("forcad-language", lang);
    }, language);
    await page.goto("/?demo=1");
    await page
      .getByRole("button", {
        name: /Kernel Club · Market/,
      })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator(".checker-live time")).toHaveCount(3);
    const list = dialog.locator(".checker-round-list");
    const card = list
      .getByRole("row")
      .filter({
        hasText: "110 CHECK FAILED",
      })
      .first();
    await expect(card.getByRole("rowheader")).toContainText(
      language === "ru" ? "Раунд" : "Round",
    );
    await expect(
      card.getByText("The checker could not complete the check"),
    ).toBeInViewport({
      ratio: 1,
    });
    await expect(card.locator(".checker-round-metric")).toHaveCount(4);
    for (const metric of await card.locator(".checker-round-metric").all()) {
      await expect(metric).toBeInViewport({
        ratio: 1,
      });
    }
    await list
      .getByRole("button", {
        name: language === "ru" ? "Раунд 127" : "Round 127",
        exact: true,
      })
      .click();
    await expect(
      list.getByText("Null Route", {
        exact: true,
      }),
    ).toBeVisible();
    const sizes = await list.evaluate((element) => {
      return [
        element.scrollWidth - element.clientWidth,
        document.documentElement.scrollWidth - innerWidth,
      ];
    });
    expect(sizes).toEqual([0, 0]);
  });
}

const preStartScoreboard: Scoreboard = {
  ...scoreboard,
  state: {
    ...scoreboard.state,
    round: 0,
    round_start: 0,
    team_tasks: [
      {
        team_id: teamId,
        task_id: taskId,
        status: -1,
        stolen: 0,
        lost: 0,
        score: 0,
        checks: 0,
        checks_passed: 0,
        message: null,
      },
    ],
  },
  config: {
    ...scoreboard.config,
    real_round: 0,
    game_running: false,
  },
  runtime: {
    ...runtime,
    phase: "waiting",
    round: 0,
    round_start: null,
  },
};

test("scrolling a 140-round game reaches the first published result", async ({
  page,
}) => {
  await page.setViewportSize({
    width: 1280,
    height: 950,
  });
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });
  const game = {
    ...scoreboard,
    state: {
      ...scoreboard.state,
      round: 140,
    },
    config: {
      ...scoreboard.config,
      rounds: 200,
      real_round: 141,
    },
    runtime: {
      ...runtime,
      round: 141,
    },
  };
  const requestedRounds: number[] = [];
  await page.routeWebSocket("**/api/v1/events/ws", () => {});
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/client/scoreboard/") {
      return route.fulfill({
        json: game,
      });
    }

    if (url.pathname === "/api/v1/client/status/") {
      return route.fulfill({
        json: game.runtime,
      });
    }

    if (url.pathname === `/api/v1/client/teams/${teamId}/tasks/${taskId}/logs/`) {
      return route.fulfill({
        json: {
          team_id: teamId,
          task_id: taskId,
          limit: 100,
          has_more: false,
          logs: [],
        },
      });
    }

    if (url.pathname === `/api/v1/client/teams/${teamId}/`) {
      const through = Number(url.searchParams.get("through_round") ?? 140);
      requestedRounds.push(through);
      const rounds = Array.from(
        {
          length: Math.min(50, through),
        },
        (_, index) => {
          const round = through - index;
          return historyEntry(round, 101, `Report ${round}`, `${round}-1`);
        },
      );
      return route.fulfill({
        json: rounds,
      });
    }

    return route.abort();
  });

  await page.goto("/?demo=0");
  await page.locator(".scoreboard-reveal .service-cell").first().click();
  const list = page.getByRole("dialog").locator(".checker-round-list");
  const rows = list.getByRole("rowheader");
  await expect(rows.first()).toHaveText("Round 140");
  expect(requestedRounds).toEqual([140]);
  await expect(rows.nth(9)).toBeInViewport({
    ratio: 1,
  });
  await expect(rows.nth(10)).not.toBeInViewport();

  await page.setViewportSize({
    width: 1280,
    height: 800,
  });
  const [dialogBox, listBox] = await Promise.all([
    page.getByRole("dialog").boundingBox(),
    list.boundingBox(),
  ]);
  expect(listBox!.y + listBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height + 1);

  await list.press("End");
  await expect(
    list.getByRole("rowheader", {
      name: "Round 90",
      exact: true,
    }),
  ).toBeAttached();
  await list.press("End");
  await expect(rows.last()).toHaveText("Round 1");
  await list.press("End");
  await expect(rows.last()).toBeInViewport({
    ratio: 1,
  });
  await expect(rows).toHaveText(
    Array.from(
      {
        length: 140,
      },
      (_, index) => {
        return `Round ${140 - index}`;
      },
    ),
  );
  await list.press("Home");
  await expect(rows.first()).toBeInViewport({
    ratio: 1,
  });
  expect(requestedRounds).toEqual([140, 90, 40]);
});

test("service history shows the latest published snapshots for the selected task", async ({
  browser,
}) => {
  const context = await createE2EContext(browser);
  const page = await context.newPage();
  const apiRequests: string[] = [];
  const historyRequests: Array<{
    task: string | null;
    through: string | null;
  }> = [];
  let activeScoreboard = scoreboard;

  try {
    await page.addInitScript(() => {
      localStorage.setItem("forcad-language", "en");
    });
    await page.routeWebSocket("**/api/v1/events/ws", () => {});
    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const request = `${route.request().method()} ${url.pathname}`;
      apiRequests.push(request);

      if (url.pathname === "/api/v1/client/scoreboard/") {
        return route.fulfill({
          json: activeScoreboard,
        });
      }

      if (url.pathname === "/api/v1/client/status/") {
        return route.fulfill({
          json: activeScoreboard.runtime,
        });
      }

      if (url.pathname === `/api/v1/client/teams/${teamId}/`) {
        historyRequests.push({
          task: url.searchParams.get("task_id"),
          through: url.searchParams.get("through_round"),
        });
        return route.fulfill({
          json: history,
        });
      }

      return route.abort();
    });

    await page.goto("/?demo=0");
    const currentCell = page
      .locator(".scoreboard-reveal .service-cell")
      .first();
    await expect(currentCell).toBeVisible();
    expect(historyRequests).toEqual([]);

    await currentCell.click();
    const dialog = page.getByRole("dialog");
    const summary = dialog.locator(".checker-round-summary");
    const list = summary.locator(".checker-round-list");
    const entries = list.locator(".checker-round-entry");
    await expect(entries).toHaveCount(12);

    for (const [index, round] of [
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1,
    ].entries()) {
      await expect(entries.nth(index).getByRole("rowheader")).toHaveText(
        `Round ${round}`,
      );
    }
    await expect(entries.nth(0)).toContainText("101");
    await expect(entries.nth(0)).toContainText("UP");
    await expect(entries.nth(2)).toContainText("999");
    await expect(entries.nth(3)).toContainText("104");
    await expect(entries.nth(3)).toContainText("DOWN");
    await expect(list.getByText(/^(PUT|GET|CHECK)$/)).toHaveCount(0);
    await expect(list.getByRole("button")).toHaveCount(1);
    await expect(summary.getByRole("columnheader")).toHaveText([
      "Round",
      "Status",
      "Checker response",
      "+FP",
      "+FLAGS",
      "-FP",
      "-FLAG",
    ]);
    await expect(entries.nth(0)).toContainText("Публичный текст раунда 12");
    await expect(entries.nth(0).getByRole("cell")).toHaveText([
      "101 UP",
      "Публичный текст раунда 12",
      "37.5",
      "3",
      "-",
      "2",
    ]);
    const firstRound = summary.getByRole("button", {
      name: "Round 12",
    });
    await firstRound.click();
    const attackers = summary.getByRole("region", {
      name: "Teams that stole your flags",
    });
    await expect(attackers.getByRole("listitem")).toHaveText([
      /Second Team.*Flags: 1.*FP: 17\.25/,
      /Third Team.*Flags: 1.*FP: -/,
    ]);
    await firstRound.click();
    await expect(entries.nth(1).getByRole("cell")).toHaveText([
      "No data",
      "-",
      "-",
      "-",
      "-",
      "-",
    ]);
    await expect(entries.nth(8).getByRole("cell")).toHaveText([
      "104 DOWN",
      "-",
      "0",
      "0",
      "0",
      "0",
    ]);
    await expect(list).not.toContainText("Older duplicate should be hidden");
    await expect(dialog).not.toContainText(
      "Current state text should not be repeated",
    );
    await expect(list).not.toContainText(
      "Future published round should be hidden",
    );
    await expect(list).not.toContainText("Other service should be hidden");
    await expect(entries.last()).toContainText("First published result");

    await expect(entries.nth(1)).toContainText("No data");
    await expect(entries.nth(1)).toContainText("-");
    await expect(entries.nth(1)).not.toContainText("UP");
    await expect(entries.nth(1)).not.toContainText("OK");
    await expect(
      entries.nth(7).getByText("OK", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(entries.nth(8)).not.toContainText("OK");
    await expect(entries.nth(8)).toContainText("-");

    const upColor = await currentCell.evaluate((cell) => {
      return getComputedStyle(cell).backgroundColor;
    });
    await expect(entries.first()).toHaveCSS("background-color", upColor);
    const neutralColor = await entries.nth(1).evaluate((entry) => {
      return getComputedStyle(entry).backgroundColor;
    });
    expect(neutralColor).not.toBe(upColor);
    await expect(entries.nth(2)).toHaveCSS("background-color", neutralColor);
    await expect(entries.nth(3)).not.toHaveCSS("background-color", upColor);
    await list.focus();
    await page.keyboard.press("End");
    await expect
      .poll(() => {
        return list.evaluate((element) => {
          return element.scrollTop;
        });
      })
      .toBeGreaterThan(0);
    await expect
      .poll(() => {
        return summary.getByRole("columnheader").evaluateAll((headers) => {
          const listTop = headers[0]
            ?.closest(".checker-round-list")
            ?.getBoundingClientRect().top;
          return (
            listTop !== undefined &&
            headers.every((header) => {
              const { left, top, width, height } =
                header.getBoundingClientRect();
              const hit = document.elementFromPoint(
                left + width / 2,
                top + height / 2,
              );
              return (
                Math.abs(top - listTop) <= 2 &&
                hit !== null &&
                header.contains(hit)
              );
            })
          );
        });
      })
      .toBe(true);

    expect(historyRequests).toEqual([
      {
        task: taskId,
        through: "12",
      },
    ]);
    expect(
      apiRequests.some((request) => {
        return request.includes("/checks/");
      }),
    ).toBe(false);

    await dialog.press("Escape");
    await page.locator(".team-identity").click();
    await expect(
      page.getByRole("heading", {
        name: "Round Test Team",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.locator(".history-table tbody tr").nth(0).locator(".history-round"),
    ).toHaveText("13");
    await expect(
      page.locator(".history-table tbody tr").nth(2).locator(".history-round"),
    ).toHaveText("11");
    expect(historyRequests.at(-1)).toEqual({
      task: null,
      through: null,
    });

    const oldRoundCell = page
      .locator(".history-table tbody tr")
      .nth(2)
      .locator(".service-cell");
    await oldRoundCell.click();
    const historicalDialog = page.getByRole("dialog");
    const historicalEntries = historicalDialog.locator(
      ".checker-round-list .checker-round-entry",
    );
    await expect(historicalEntries).toHaveCount(11);
    await expect(historicalEntries.first()).toContainText("Round 11");
    await expect(historicalEntries.last().getByRole("rowheader")).toHaveText(
      "Round 1",
    );
    await expect(historicalDialog).not.toContainText("Round 12");
    await expect(historicalDialog).not.toContainText(
      "Future published round should be hidden",
    );
    expect(historyRequests.at(-1)).toEqual({
      task: taskId,
      through: "11",
    });

    await historicalDialog.press("Escape");
    activeScoreboard = preStartScoreboard;
    await page.goto("/?demo=0");
    const preStartCell = page
      .locator(".scoreboard-reveal .service-cell")
      .first();
    await expect(preStartCell).toBeVisible();
    await preStartCell.click();
    const preStartDialog = page.getByRole("dialog");
    await expect(preStartDialog.getByRole("status")).toHaveText(
      "The game has not started",
    );
    await expect(
      preStartDialog.locator(".checker-round-list .checker-round-entry"),
    ).toHaveCount(0);
    await expect(preStartDialog).not.toContainText("UP");
    await expect(preStartDialog).not.toContainText("OK");
  } finally {
    await context.close();
  }
});

test("checker results appear independently before their round is published", async ({ page }) => {
  test.setTimeout(20_000);
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });
  let activeScoreboard = scoreboard;
  let socket: WebSocketRoute | undefined;
  const finishedAt = "2026-01-01T00:01:02Z";
  const log = (id: number, entryRound: number, action: string, status: number, message: string): CheckerLog => {
    return {
      id: `0199f7c0-0000-7000-8000-${String(id).padStart(12, "0")}`,
      round: entryRound,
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
  const logs = [log(1, 12, "get", 101, "Previous round GET")];
  await page.routeWebSocket("**/api/v1/events/ws", (connection) => {
    socket = connection;
  });
  await page.route("**/api/v1/**", async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/v1/client/scoreboard/":
        return route.fulfill({
          json: activeScoreboard
        });
      case "/api/v1/client/status/":
        return route.fulfill({
          json: activeScoreboard.runtime
        });
      case `/api/v1/client/teams/${teamId}/`:
        return route.fulfill({
          json: history
        });
      case `/api/v1/client/teams/${teamId}/tasks/${taskId}/logs/`:
        return route.fulfill({
          json: {
            team_id: teamId,
            task_id: taskId,
            limit: 100,
            has_more: false,
            logs
          },
        });
      default:
        return route.abort();
    }
  });

  await page.goto("/?demo=0");
  await page.locator(".scoreboard-reveal .service-cell").first().click();
  const dialog = page.getByRole("dialog");
  const current = dialog.getByRole("region", {
    name: "Current round 13"
  });
  await expect(current).toBeVisible({
    timeout: 3000
  });
  await expect(current.getByText("No result yet", {
    exact: true
  })).toHaveCount(3);
  const actionLabels = current.locator("dt");
  await expect(actionLabels).toHaveText(["CHECK (0)", "PUT (0)", "GET (0)"], {
    timeout: 3000,
  });
  await expect(current).not.toContainText("Previous round GET");

  logs.unshift(log(2, 13, "check", 101, "Service responds"));
  await expect(current).toContainText("Service responds");
  await expect(current).toContainText("101 UP");
  await expect(current.locator("time")).toHaveAttribute("datetime", finishedAt);
  await expect(actionLabels).toHaveText(["CHECK (1)", "PUT (0)", "GET (0)"]);
  await expect(current.getByText("No result yet", {
    exact: true
  })).toHaveCount(2);
  logs.unshift(log(3, 13, "put", 104, "Storage connection refused"));
  await expect(current).toContainText("Storage connection refused");
  await expect(current).toContainText("104 DOWN");
  await expect(actionLabels).toHaveText(["CHECK (1)", "PUT (1)", "GET (0)"]);
  await expect(current.getByText("No result yet", {
    exact: true
  })).toHaveCount(1);
  logs.unshift(log(4, 13, "get", 102, "Flag was missing"));
  logs.unshift(...Array.from({
    length: 9,
  }, (_, index) => log(5 + index, 13, "put", 101, "PUT completed")));
  await expect(actionLabels).toHaveText(["CHECK (1)", "PUT (10)", "GET (1)"]);
  await expect(current).toContainText("Flag was missing");
  await expect(current).toContainText("102 CORRUPT");
  await expect(current.getByText("No result yet", {
    exact: true
  })).toHaveCount(0);
  const historyList = dialog.locator(".checker-round-list");
  await expect(historyList.getByRole("rowheader", {
    name: "Round 13",
    exact: true
  })).toHaveCount(0);

  activeScoreboard = {
    ...scoreboard,
    state: {
      ...scoreboard.state,
      round: 13
    },
    runtime: {
      ...runtime,
      round: 14,
      round_start: 1780
    },
  };
  if (!socket) {
    throw new Error("The public WebSocket is not connected.");
  }

  socket.send(JSON.stringify({
    type: "init_scoreboard",
    payload: {
      data: activeScoreboard
    },
    timestamp: "2026-01-01T00:02:00Z",
  }));
  const next = dialog.getByRole("region", {
    name: "Current round 14"
  });
  await expect(next).toBeVisible();
  await expect(next.getByText("No result yet", {
    exact: true
  })).toHaveCount(3);
  await expect(next.locator("dt")).toHaveText(["CHECK (0)", "PUT (0)", "GET (0)"]);
  await expect(next).not.toContainText("Service responds");
  await expect(historyList.getByRole("rowheader", {
    name: "Round 13",
    exact: true
  })).toBeVisible();
});

test("open checker history resets across generations but stays anchored across live rounds", async ({
  browser,
}) => {
  const context = await createE2EContext(browser);
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });
  let activeScoreboard = scoreboard;
  const sockets: WebSocketRoute[] = [];
  const historyRequests: Array<{
    task: string | null;
    through: string | null;
  }> = [];

  try {
    await page.routeWebSocket("**/api/v1/events/ws", (socket) => {
      sockets.push(socket);
    });
    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/v1/client/scoreboard/") {
        return route.fulfill({
          json: activeScoreboard,
        });
      }

      if (url.pathname === "/api/v1/client/status/") {
        return route.fulfill({
          json: activeScoreboard.runtime,
        });
      }

      if (url.pathname === `/api/v1/client/teams/${teamId}/`) {
        historyRequests.push({
          task: url.searchParams.get("task_id"),
          through: url.searchParams.get("through_round"),
        });
        return route.fulfill({
          json: history,
        });
      }

      return route.abort();
    });

    await page.goto("/?demo=0");
    const cell = page.locator(".scoreboard-reveal .service-cell").first();
    await expect(cell).toBeVisible();
    await expect.poll(() => {
      return sockets.length;
    }).toBeGreaterThan(0);

    await cell.click();
    const dialog = page.getByRole("dialog");
    const summary = dialog.locator(".checker-round-summary");
    const list = summary.locator(".checker-round-list");
    const scrollPosition = () => {
      return list.evaluate((element) => {
        return element.scrollTop;
      });
    };
    await expect(list.locator(".checker-round-entry")).toHaveCount(12);
    await expect.poll(() => {
      return historyRequests.length;
    }).toBe(1);
    expect(historyRequests[0]).toEqual({
      task: taskId,
      through: "12",
    });

    await summary.getByRole("button", {
      name: "Round 12",
    }).click();
    await expect(summary.getByRole("region", {
      name: "Teams that stole your flags",
    })).toBeVisible();
    await list.focus();
    await page.keyboard.press("End");
    await expect.poll(scrollPosition).toBeGreaterThan(0);

    const score = page.locator(".scoreboard-table tbody tr")
      .first()
      .locator(".service-cell .service-metric")
      .nth(1)
      .locator("strong");
    const socket = sockets.at(-1);
    if (!socket) {
      throw new Error("The public WebSocket is not connected.");
    }

    socket.send(JSON.stringify({
      type: "update_scoreboard",
      payload: {
        data: {
          ...activeScoreboard.state,
          round: 13,
          round_start: 1780,
          team_tasks: activeScoreboard.state.team_tasks.map((entry) => {
            return {
              ...entry,
              score: 1234,
            };
          }),
        },
      },
      timestamp: "2026-11-01T04:15:00Z",
    }));
    await expect.poll(async () => {
      return (await score.textContent() ?? "").replace(/\D/g, "");
    }).toBe("1234");
    await expect(summary.getByRole("region", {
      name: "Teams that stole your flags",
    })).toBeVisible();
    await expect.poll(scrollPosition).toBeGreaterThan(0);
    expect(historyRequests).toHaveLength(1);

    activeScoreboard = {
      ...scoreboard,
      state: {
        ...scoreboard.state,
        round: 15,
        round_start: 1900,
        team_tasks: scoreboard.state.team_tasks.map((entry) => {
          return {
            ...entry,
            score: 1500,
          };
        }),
      },
      runtime: {
        ...runtime,
        generation: runtime.generation + 1,
        round: 15,
        round_start: 1900,
      },
    };
    socket.send(JSON.stringify({
      type: "init_scoreboard",
      payload: {
        data: activeScoreboard,
      },
      timestamp: "2026-11-01T04:16:00Z",
    }));

    await expect.poll(async () => {
      return (await score.textContent() ?? "").replace(/\D/g, "");
    }).toBe("1500");
    await expect(dialog).toBeVisible();
    await expect(summary.getByRole("region", {
      name: "Teams that stole your flags",
    })).toHaveCount(0);
    await expect(list.locator(".checker-round-entry")).toHaveCount(13);
    await expect.poll(() => {
      return historyRequests.length;
    }).toBe(2);
    expect(historyRequests.at(-1)).toEqual({
      task: taskId,
      through: "15",
    });
    await expect.poll(scrollPosition).toBe(0);
  } finally {
    await context.close();
  }
});
