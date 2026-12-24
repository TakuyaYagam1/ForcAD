import { expect, test } from "@playwright/test";
import type { AdminCheckerOverview } from "../src/shared/api/generated/schemas/admin/adminCheckerOverview.zod";
import type { AdminCheckerStats } from "../src/shared/api/generated/schemas/admin/adminCheckerStats.zod";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";

const serviceId = "0199f7c0-0000-7000-8000-000000000099";
const firstTeamId = "0199f7c0-0000-7000-8000-000000000001";
const secondTeamId = "0199f7c0-0000-7000-8000-000000000002";

function count(maximum: number, reported = 0, failed = 0, noResult = 0) {
  return {
    maximum,
    reported,
    failed,
    no_result: noResult,
  };
}

test("services overview shows completed-round states and drills into the exact checker result", async ({
  page,
}) => {
  const runtime: Scoreboard["runtime"] = {
    phase: "paused",
    practice: false,
    reset_pending: false,
    generation: 1,
    scheduled_start: "2026-01-01T00:00:00Z",
    can_start: false,
    can_start_practice: false,
    round: 5,
    round_start: 1000,
    paused_at: 1030,
    paused_seconds: 0,
    round_time: 60,
    round_waiting: false,
    results_pending: false,
    public_board_frozen: false,
    public_board_manual_unfreeze: false,
  };
  const teams: Scoreboard["teams"] = [
    {
      id: firstTeamId,
      name: "Team Alpha",
      ip: "192.0.2.1",
      kind: "player",
      highlighted: false,
      active: true,
      logo_path: "",
    },
    {
      id: secondTeamId,
      name: "Team Beta",
      ip: "192.0.2.2",
      kind: "player",
      highlighted: false,
      active: true,
      logo_path: "",
    },
  ];
  const board: Scoreboard = {
    runtime,
    teams,
    tasks: [{
      id: serviceId,
      name: "Vault"
    }],
    state: {
      round: 4,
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
      real_round: 5,
      game_running: false,
      public_scoreboard_freeze_rounds: 0,
    },
  };
  const overview: AdminCheckerOverview = {
    service_id: serviceId,
    current_round: 5,
    rounds: [4, 3, 2, 1],
    teams: [
      {
        team_id: firstTeamId,
        name: "Team Alpha"
      },
      {
        team_id: secondTeamId,
        name: "Team Beta"
      },
    ],
    cells: [
      {
        team_id: firstTeamId,
        round: 4,
        state: "down",
        successful_put: true
      },
      {
        team_id: secondTeamId,
        round: 4,
        state: "up",
        successful_put: false
      },
      {
        team_id: firstTeamId,
        round: 3,
        state: "timed_out",
        successful_put: false
      },
      {
        team_id: secondTeamId,
        round: 3,
        state: "no_result",
        successful_put: false
      },
      {
        team_id: firstTeamId,
        round: 2,
        state: "no_telemetry",
        successful_put: false
      },
      {
        team_id: secondTeamId,
        round: 2,
        state: "no_telemetry",
        successful_put: false
      },
      {
        team_id: firstTeamId,
        round: 1,
        state: "pending",
        successful_put: false
      },
      {
        team_id: secondTeamId,
        round: 1,
        state: "problem",
        successful_put: false
      },
    ],
    round_put_coverage: [
      {
        round: 4,
        has_telemetry: true,
        successful_teams: 1,
        total_teams: 2
      },
      {
        round: 3,
        has_telemetry: true,
        successful_teams: 0,
        total_teams: 2
      },
      {
        round: 2,
        has_telemetry: false,
        successful_teams: 0,
        total_teams: 2
      },
      {
        round: 1,
        has_telemetry: true,
        successful_teams: 0,
        total_teams: 2
      },
    ],
  };
  const teamsAdmin = teams.map((team) => {
    return {
      ...team,
      version: "overview-team-v1",
      token: "0".repeat(16),
    };
  });
  const tasksAdmin = board.tasks.map((task) => {
    return {
      version: "overview-service-v1",
      ...task,
      checker: "check.py",
      gets: 2,
      puts: 3,
      places: 5,
      checker_timeout: 15,
      checker_type: "hackerdom",
      env_path: "",
      default_score: 2500,
      get_period: 10,
      active: true,
    };
  });
  const overviewRequests: Array<{
    service: string | null;
    rounds: string | null
  }> = [];
  const detailRequests: Array<{
    team: string | null;
    round: string | null
  }> = [];

  let sendBoard!: () => void;
  await page.routeWebSocket("**/api/v1/events/ws", (socket) => {
    sendBoard = () => socket.send(JSON.stringify({
      type: "init_scoreboard",
      payload: {
        data: board,
      },
      timestamp: new Date().toISOString(),
    }));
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
      json: teamsAdmin
    });
  });
  await page.route("**/api/v1/admin/tasks/", (route) => {
    return route.fulfill({
      json: tasksAdmin
    });
  });
  await page.route("**/api/v1/client/scoreboard/", (route) => {
    return route.fulfill({
      json: board
    });
  });
  await page.route("**/api/v1/client/status/", (route) => {
    return route.fulfill({
      json: runtime
    });
  });
  await page.route("**/api/v1/admin/checker-overview/**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    overviewRequests.push({
      service: params.get("service_id"),
      rounds: params.get("rounds"),
    });
    return route.fulfill({
      json: overview
    });
  });
  await page.route("**/api/v1/admin/checker-stats/**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    detailRequests.push({
      team: params.get("team_id"),
      round: params.get("round"),
    });
    const stats: AdminCheckerStats = {
      team_id: firstTeamId,
      round: 4,
      tasks: [
        {
          task_id: serviceId,
          name: "Vault",
          check: count(1, 1),
          put: {
            ...count(3, 1, 1),
            statuses: [{
              status: 104,
              count: 1
            }],
          },
          get: count(2, 1),
        },
      ],
    };
    return route.fulfill({
      json: stats
    });
  });

  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "ru");
  });
  await page.setViewportSize({
    width: 390,
    height: 844
  });
  await page.goto("/admin/services");

  const checkerPanel = page.getByRole("region", {
    name: "Чекеры"
  });
  const teamSelect = checkerPanel.getByRole("combobox", {
    name: "Команда / сервер",
  });
  await expect(teamSelect.locator("option")).toHaveCount(3);
  await teamSelect.selectOption("all");

  const overviewRegion = page.getByRole("region", {
    name: "Состояние чекеров по командам",
  });
  await expect(overviewRegion).toBeVisible();
  await expect(overviewRegion.getByRole("rowheader", {
    name: "Team Alpha"
  })).toBeVisible();
  await expect(overviewRegion.getByRole("rowheader", {
    name: "Team Beta"
  })).toBeVisible();
  await expect(overviewRegion.getByText("Проблема", {
    exact: true
  })).toBeVisible();
  await expect(overviewRegion.getByText("Выполняется", {
    exact: true
  })).toBeVisible();
  await expect(overviewRegion.getByText("1 из 2 команд", {
    exact: true
  })).toBeVisible();
  await expect(overviewRegion.getByRole("columnheader", {
    name: "Раунд 5"
  })).toHaveCount(0);
  await expect
    .poll(() => overviewRequests.length)
    .toBe(1);
  expect(overviewRequests[0]).toEqual({
    service: serviceId,
    rounds: "10"
  });

  const matrix = overviewRegion.locator(".checker-overview__matrix-scroll");
  expect(await matrix.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);

  await expect(checkerPanel.getByRole("spinbutton")).toHaveCount(0);

  // Neither phase polls. Settled results must arrive without leaving Services.
  runtime.phase = "finished";
  runtime.paused_at = null;
  overview.cells = overview.cells.map((cell) =>
    cell.state === "pending" ? {
      ...cell,
      state: "up",
    } : cell);
  sendBoard();
  await expect(overviewRegion.getByRole("button", {
    name: "Team Alpha, раунд 1: UP",
  })).toBeVisible();

  const downCell = overviewRegion.getByRole("button", {
    name: "Team Alpha, раунд 4: DOWN",
  });
  await downCell.click();
  await expect(teamSelect).toHaveValue(firstTeamId);
  await expect(checkerPanel.getByRole("combobox", {
    name: "Сервис"
  })).toHaveValue(serviceId);
  await expect(checkerPanel.getByRole("spinbutton", {
    name: "Раунд для просмотра"
  })).toHaveValue("4");
  await expect
    .poll(() => detailRequests)
    .toContainEqual({
      team: firstTeamId,
      round: "4"
    });
  await expect(
    checkerPanel.getByRole("article", {
      name: "Vault"
    }).getByText("104 DOWN"),
  ).toBeVisible();
});
