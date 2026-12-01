import { expect, test, type WebSocketRoute } from "@playwright/test";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";

const teamId = "0199f7c0-0000-7000-8000-000000000001";
const taskId = "0199f7c0-0000-7000-8000-000000000010";
type RuntimePhase = "running" | "paused";

function runtime(phase: RuntimePhase, round: number, generation: number): Scoreboard["runtime"] {
  return {
    phase,
    practice: false,
    reset_pending: false,
    generation,
    scheduled_start: "2026-11-01T00:00:00.000Z",
    can_start: false,
    can_start_practice: false,
    round,
    round_start: round * 100,
    paused_at: phase === "paused" ? 1_764_000_120 : null,
    paused_seconds: 0,
    round_time: 120,
    round_waiting: false,
    results_pending: false,
  };
}

function scoreboard(phase: RuntimePhase, round: number, generation: number): Scoreboard {
  const gameRuntime = runtime(phase, round, generation);
  return {
    state: {
      round,
      round_start: round * 100,
      team_tasks: [{
        team_id: teamId,
        task_id: taskId,
        status: 101,
        stolen: 0,
        lost: 0,
        score: round * 100,
        checks: 8,
        checks_passed: 8,
        message: "Published test cell",
      }],
    },
    teams: [{
      id: teamId,
      name: "First Team",
      ip: "192.0.2.1",
      kind: "player",
      highlighted: false,
      active: true,
      logo_path: "",
    }],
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
      round_time: 120,
      rounds: 50,
      mode: "classic",
      timezone: "UTC",
      start_time: gameRuntime.scheduled_start,
      real_round: round,
      game_running: true,
    },
    runtime: gameRuntime,
  };
}

test("public round counter follows limit changes and rollback without a reload", async ({ page }) => {
  let board = scoreboard("running", 127, 7);
  board.state.round = 126;
  board.config.rounds = 300;
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket("**/api/v1/events/ws", (socket) => {
    sockets.push(socket);
  });
  await page.route("**/api/v1/client/scoreboard/", (route) => {
    return route.fulfill({
      json: board,
    });
  });
  await page.route("**/api/v1/client/status/", (route) => {
    return route.fulfill({
      json: board.runtime,
    });
  });

  await page.setViewportSize({
    width: 390,
    height: 844,
  });
  await page.goto("/?demo=0");
  const counter = page.getByRole("banner").locator(".header-round");
  await expect(counter).toHaveText("Раунд 127/300");
  await expect(counter).toBeInViewport();
  await expect.poll(() => {
    return sockets.length;
  }).toBeGreaterThan(0);

  const publish = () => {
    sockets.at(-1)!.send(JSON.stringify({
      type: "init_scoreboard",
      payload: {
        data: board,
      },
      timestamp: "2026-11-01T04:15:00Z",
    }));
  };
  board.config.rounds = 360;
  publish();
  await expect(counter).toHaveText("Раунд 127/360");

  board = scoreboard("paused", 120, 8);
  board.config.rounds = 360;
  publish();
  await expect(counter).toHaveText("Раунд 120/360");

  board.config.rounds = null;
  publish();
  await expect(counter).toHaveText("Раунд 120");
});

test("paused game downloads a backup before rollback and stays paused", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "ru");
  });
  let phase: RuntimePhase = "running";
  let round = 12;
  let generation = 7;
  let rollbackBody: Record<string, unknown> | undefined;
  let backupExported = false;
  let rollbackAfterExport = false;
  const sockets: WebSocketRoute[] = [];
  const csrfToken = "c".repeat(64);

  await page.routeWebSocket("**/api/v1/events/ws", (socket) => {
    sockets.push(socket);
  });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/v1/admin/status/") {
      return route.fulfill({
        json: {
          status: "ok",
          username: "organizer",
          csrf_token: csrfToken,
        },
      });
    }

    if (pathname === "/api/v1/client/status/") {
      return route.fulfill({
        json: runtime(phase, round, generation),
      });
    }

    if (pathname === "/api/v1/client/scoreboard/") {
      return route.fulfill({
        json: scoreboard(phase, round, generation),
      });
    }

    if (pathname === "/api/v1/client/config/") {
      return route.fulfill({
        json: scoreboard(phase, round, generation).config,
      });
    }

    if (pathname === "/api/v1/client/events/") {
      return route.fulfill({
        json: [],
      });
    }

    if (pathname === "/api/v1/admin/game/pause/" && request.method() === "POST") {
      expect(request.headers()["x-csrf-token"]).toBe(csrfToken);
      phase = "paused";
      return route.fulfill({
        json: runtime(phase, round, generation),
      });
    }

    if (pathname === "/api/v1/admin/game/round-rollback/" && request.method() === "GET") {
      expect(phase).toBe("paused");
      return route.fulfill({
        json: {
          generation,
          current_round: round,
          available_rounds: [8, 6, 2],
        },
      });
    }

    if (pathname === "/api/v1/admin/game/round-rollback/" && request.method() === "POST") {
      expect(request.headers()["x-csrf-token"]).toBe(csrfToken);
      rollbackBody = request.postDataJSON() as Record<string, unknown>;
      rollbackAfterExport = backupExported;
      phase = "paused";
      round = 8;
      generation = 8;
      return route.fulfill({
        json: runtime(phase, round, generation),
      });
    }

    if (pathname === "/api/v1/admin/backup/export/" && request.method() === "GET") {
      backupExported = true;
      return route.fulfill({
        headers: {
          "content-type": "application/gzip",
          "content-disposition": 'attachment; filename="forcad-pre-rollback-20261130T120000Z.tar.gz"',
        },
        body: Buffer.from("synthetic backup fixture"),
      });
    }

    return route.abort();
  });

  await page.goto("/admin/scoreboard?demo=0");
  await expect(page.getByRole("region", {
    name: "Управление игрой"
  })).toBeVisible();
  const pause = page.getByRole("button", {
    name: "Приостановить",
    exact: true
  });
  const resume = page.getByRole("button", {
    name: "Продолжить",
    exact: true
  });
  await expect(pause).toBeVisible();
  const totalScore = page.locator(".scoreboard-table tbody tr").first().locator(".total-column");
  await expect(totalScore).toContainText(/1[\s,.]200/);
  await pause.click();
  await expect(resume).toBeVisible();

  await page.getByRole("button", {
    name: "Откатить раунд",
    exact: true
  }).click();
  const dialog = page.getByRole("dialog");
  const target = dialog.getByLabel("Откатить до конца раунда", {
    exact: true
  });
  await expect(target).toBeVisible();
  await expect(target.locator("option")).toHaveText(["Раунд 8", "Раунд 6", "Раунд 2"]);
  await target.selectOption("8");

  const rollbackButton = dialog.getByRole("button", {
    name: "Подтвердить откат",
    exact: true
  });
  await expect(rollbackButton).toBeDisabled();
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", {
    name: "Скачать резервную копию",
    exact: true
  }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^forcad-pre-rollback-.*\.tar\.gz$/);
  await expect(dialog.getByText("Убедитесь, что полный архив сохранен.", {
    exact: true
  })).toBeVisible();
  await expect(rollbackButton).toBeDisabled();
  await dialog.getByLabel("Я сохранил резервную копию", {
    exact: true
  }).check();
  await expect(rollbackButton).toBeEnabled();

  await expect(dialog.getByText(/После выбранного раунда 8 будут безвозвратно удалены очки, события и флаги/)).toBeVisible();
  await expect(dialog.getByText(/Внешние сервисы команд не откатываются/)).toBeVisible();
  await rollbackButton.click();

  await expect(resume).toBeVisible();
  await expect(totalScore).toContainText("800");
  expect(phase).toBe("paused");
  expect(round).toBe(8);
  expect(generation).toBe(8);
  expect(rollbackBody).toEqual({
    generation: 7,
    current_round: 12,
    round: 8,
    confirm: true,
  });
  expect(rollbackAfterExport).toBe(true);
});
