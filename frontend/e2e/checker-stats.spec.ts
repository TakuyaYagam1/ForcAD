import { expect, test } from "@playwright/test";
import type { AdminCheckerStats } from "../src/shared/api/generated/schemas/admin/adminCheckerStats.zod";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";

const taskId = "0199f7c0-0000-7000-8000-000000000099";
const marketId = "0199f7c0-0000-7000-8000-000000000098";

function count(maximum: number, reported = 0, failed = 0, noResult = 0) {
  return {
    maximum,
    reported,
    failed,
    no_result: noResult,
  };
}

test("checker stats default to all rounds and apply exact rounds on Enter", async ({
  page,
}) => {
  const teams: Scoreboard["teams"] = Array.from(
    {
      length: 20,
    },
    (_, i) => {
      return {
        id: `0199f7c0-0000-7000-8000-${String(i + 1).padStart(12, "0")}`,
        name:
          i === 19
            ? "International University Championship Infrastructure Research Team"
            : `Team ${i + 1}`,
        ip: `192.0.2.${i + 1}`,
        kind: "player",
        highlighted: false,
        active: true,
        logo_path: "",
      };
    },
  );
  const runtime: Scoreboard["runtime"] = {
    phase: "running",
    practice: false,
    reset_pending: false,
    generation: 1,
    scheduled_start: "2026-01-01T00:00:00Z",
    can_start: false,
    can_start_practice: false,
    round: 7,
    round_start: 1000,
    paused_at: null,
    paused_seconds: 0,
    round_time: 60,
    round_waiting: false,
    results_pending: false,
    public_board_frozen: false,
    public_board_manual_unfreeze: false,
  };
  const board: Scoreboard = {
    runtime,
    teams,
    tasks: [
      {
        id: taskId,
        name: "Vault",
      },
      {
        id: marketId,
        name: "Market",
      },
    ],
    state: {
      round: 6,
      round_start: 940,
      team_tasks: [],
    },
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
      real_round: 7,
      game_running: true,
      public_scoreboard_freeze_rounds: 0,
    },
  };
  let secondTeamReports = 0;
  let restoredGame = false;
  const statsRequests: Array<{
    team: string | null;
    round: number;
  }> = [];
  const historyRequests: Array<{
    task: string | null;
    through: string | null;
  }> = [];
  await page.routeWebSocket("**/api/v1/events/ws", () => {
    // Keep the HTTP fixtures authoritative for the test.
  });
  await page.route("**/api/v1/admin/status/", (route) => {
    return route.fulfill({
      json: {
        status: "ok",
        username: "operator",
        csrf_token: "0".repeat(64),
      },
    });
  });
  await page.route("**/api/v1/admin/teams/", (route) => {
    return route.fulfill({
      json: teams.map((team) => {
        return {
          ...team,
          version: "checker-team-v1",
          token: "0".repeat(16),
        };
      }),
    });
  });
  await page.route("**/api/v1/admin/tasks/", (route) => {
    return route.fulfill({
      json: board.tasks.map((task) => {
        return {
          version: "checker-task-v1",
          ...task,
          checker: "check.py",
          gets: 2,
          puts: 5,
          places: 5,
          checker_timeout: 15,
          checker_type: "hackerdom",
          env_path: "",
          default_score: 2500,
          get_period: 10,
          active: true,
        };
      }),
    });
  });
  await page.route("**/api/v1/client/scoreboard/", (route) => {
    return route.fulfill({
      json: board,
    });
  });
  await page.route("**/api/v1/client/status/", (route) => {
    return route.fulfill({
      json: runtime,
    });
  });
  await page.route(
    (url) => {
      return url.pathname === `/api/v1/client/teams/${teams[1].id}/`;
    },
    (route) => {
      const url = new URL(route.request().url());
      historyRequests.push({
        task: url.searchParams.get("task_id"),
        through: url.searchParams.get("through_round"),
      });
      return route.fulfill({
        json: [
          {
            team_id: teams[1].id,
            task_id: taskId,
            round: Number(url.searchParams.get("through_round")),
            status: 104,
            stolen: 0,
            lost: 0,
            round_flags_lost: null,
            round_flags_captured: null,
            round_opponent_fp: null,
            round_fp_gained: null,
            score: 0,
            checks: 0,
            checks_passed: 0,
            timestamp: "2026-01-01T00:00:00Z",
            message: "Published round snapshot",
          },
        ],
      });
    },
  );
  await page.route("**/api/v1/admin/checker-stats/**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const team = params.get("team_id");
    const round = Number(params.get("round"));
    statsRequests.push({
      team,
      round,
    });
    if (team !== teams[0].id && team !== teams[1].id) {
      return route.fulfill({
        status: 503,
        json: {
          error: "Unavailable",
        },
      });
    }

    const allRounds = round === -1;
    const first = team === teams[0].id && (round === 7 || allRounds);
    const snapshotOnly = team === teams[1].id && (round === 5 || restoredGame);
    const reported = allRounds
      ? team === teams[0].id
        ? 8
        : secondTeamReports
      : first
        ? 5
        : round === 7
          ? secondTeamReports
          : round === 6
            ? 3
            : 0;
    const stats: AdminCheckerStats = {
      team_id: team,
      round,
      tasks: [
        {
          task_id: taskId,
          name: "Vault",
          check: snapshotOnly ? count(0) : count(allRounds ? 2 : 1, 1),
          put: {
            ...count(
              snapshotOnly ? 0 : allRounds ? 10 : 5,
              snapshotOnly ? 0 : reported,
              first ? 1 : 0,
            ),
            ...(first && {
              statuses: [
                {
                  status: 104,
                  count: 1,
                },
              ],
            }),
          },
          get: {
            ...count(snapshotOnly ? 0 : allRounds ? 4 : 2, 0, 0, first ? 2 : 0),
            timed_out: first ? 1 : 0,
            ...(first && {
              failure_message: "service did not respond",
            }),
          },
          ...(first && {
            diagnostic: "workflow timed out",
          }),
        },
        {
          task_id: marketId,
          name: "Market",
          check: count(1, 1),
          put: count(1, 1),
          get: count(0),
        },
      ],
    };
    return route.fulfill({
      json: stats,
    });
  });

  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "ru");
  });
  await page.goto("/admin/scoreboard");
  await expect(
    page.getByRole("navigation", {
      name: "Разделы админки",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", {
      name: "Чекеры",
    }),
  ).toHaveCount(0);
  await page.goto("/admin/services");
  const panel = page.getByRole("region", {
    name: "Чекеры",
  });
  const select = panel.getByRole("combobox", {
    name: "Команда / сервер",
  });
  const counts = panel
    .getByRole("article", {
      name: "Vault",
    })
    .getByRole("definition");
  const roundInput = panel.getByRole("spinbutton", {
    name: "Раунд для просмотра",
  });
  await expect(select.locator("option")).toHaveCount(21);
  await expect(roundInput).toHaveValue("");
  await expect(roundInput).toHaveAttribute("placeholder", "Все раунды");
  await expect(
    panel.getByRole("article", {
      name: "Market",
    }),
  ).toBeVisible();
  await expect
    .poll(() => {
      return statsRequests.some(({ team, round }) => {
        return team === teams[0].id && round === -1;
      });
    })
    .toBe(true);
  expect(historyRequests).toEqual([]);
  const service = panel.getByRole("combobox", {
    name: "Сервис",
  });
  const teamBounds = (await select.boundingBox())!;
  const serviceBounds = (await service.boundingBox())!;
  const roundBounds = (await roundInput.boundingBox())!;
  expect(serviceBounds.x - teamBounds.x - teamBounds.width).toBeCloseTo(12, 0);
  expect(roundBounds.x - serviceBounds.x - serviceBounds.width).toBeCloseTo(
    12,
    0,
  );
  expect(teamBounds.y + teamBounds.height).toBeCloseTo(
    roundBounds.y + roundBounds.height,
    0,
  );
  await service.selectOption(taskId);
  await expect(
    panel.getByRole("article", {
      name: "Market",
    }),
  ).toHaveCount(0);
  await expect(counts.nth(1)).toContainText("Сохранено: 8/10");
  await expect(counts.nth(1)).toContainText("ошибок: 1");
  await expect(counts.nth(1)).toContainText("104 DOWN × 1");
  await expect(counts.nth(2)).toContainText("нет результата: 2");
  await expect(counts.nth(2)).toContainText("таймаутов: 1");
  await expect(counts.nth(2)).toContainText("service did not respond");
  await expect(panel.getByText("workflow timed out")).toBeVisible();
  secondTeamReports = 2;
  await select.selectOption(teams[1].id);
  await expect(counts.nth(1)).toContainText("2/10");
  await roundInput.fill("6");
  await roundInput.press("Enter");
  await expect(counts.nth(1)).toContainText("3/5");
  runtime.round = 8;
  await expect(roundInput).toHaveAttribute("max", "8");
  await expect(counts.nth(1)).toContainText("3/5");
  await roundInput.fill("5");
  await roundInput.press("Enter");
  await expect(panel).toContainText("Данных о запуске чекера нет.");
  await expect(panel).toContainText("104 DOWN");
  expect(historyRequests).toEqual([
    {
      task: taskId,
      through: "5",
    },
  ]);
  await roundInput.fill("");
  await expect(counts.nth(1)).toContainText("2/10");
  expect(historyRequests).toHaveLength(1);
  await select.selectOption(teams[2].id);
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(counts).toHaveCount(0);
  restoredGame = true;
  await select.selectOption(teams[1].id);
  await expect(
    panel.getByText(
      "Данных о запусках чекера нет. Ниже - опубликованные итоги раундов.",
    ),
  ).toBeVisible();
  await expect(
    panel.getByRole("rowheader", {
      name: "Раунд 6",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    panel.getByText("Published round snapshot", {
      exact: true,
    }),
  ).toBeVisible();
});
