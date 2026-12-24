import { expect, test } from "@playwright/test";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";

interface AnnouncementPayload {
  title: string;
  markdown: string;
}

const runtime: Scoreboard["runtime"] = {
  phase: "running",
  practice: false,
  reset_pending: false,
  generation: 1,
  scheduled_start: "2026-01-01T00:00:00Z",
  can_start: false,
  can_start_practice: false,
  round: 1,
  round_start: 1,
  paused_at: null,
  paused_seconds: 0,
  round_time: 60,
  round_waiting: false,
  results_pending: false,
  public_board_frozen: false,
  public_board_manual_unfreeze: false,
};

const board: Scoreboard = {
  state: {
    round_start: 1,
    round: 1,
    team_tasks: [],
  },
  teams: [],
  tasks: [],
  config: {
    id: 1,
    flag_lifetime: 1,
    game_hardness: 1,
    inflation: false,
    volga_attacks_mode: false,
    round_time: 60,
    rounds: 10,
    mode: "classic",
    timezone: "UTC",
    start_time: runtime.scheduled_start,
    real_round: 1,
    game_running: true,
    public_scoreboard_freeze_rounds: 0,
  },
  runtime,
};

test(
  "admin can preview, retry, and confirm an announcement",
  async ({ page }) => {
    const requests: AnnouncementPayload[] = [];
    let releaseSuccess!: () => void;
    let signalSuccessRequest!: () => void;
    const successResponseGate = new Promise<void>((resolve) => {
      releaseSuccess = resolve;
    });
    const successRequestReceived = new Promise<void>((resolve) => {
      signalSuccessRequest = resolve;
    });

    await page.routeWebSocket("**/api/v1/events/ws", () => {});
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
        json: [],
      });
    });
    await page.route("**/api/v1/admin/tasks/", (route) => {
      return route.fulfill({
        json: [],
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
    await page.route("**/api/v1/admin/events/", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fulfill({
          status: 404,
          json: {
            message: "Not found",
          },
        });
        return;
      }

      const payload = route.request().postDataJSON() as AnnouncementPayload;
      requests.push(payload);
      if (requests.length === 1) {
        await route.abort();
        return;
      }

      signalSuccessRequest();
      await successResponseGate;
      await route.fulfill({
        status: 201,
        json: {
          id: "announcement-1",
          kind: "admin_message",
          created_at: new Date().toISOString(),
          title: payload.title,
          markdown: payload.markdown,
          author: "Organizer",
        },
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

    const trigger = page.getByRole("button", {
      name: "Опубликовать объявление",
      exact: true,
    });
    const dialog = page.getByRole("dialog", {
      name: "Опубликовать объявление",
    });
    await expect(trigger).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await trigger.click();
    await expect(dialog).toBeVisible();

    const title = dialog.getByLabel("Заголовок объявления", {
      exact: true,
    });
    const body = dialog.getByLabel("Текст объявления", {
      exact: true,
    });
    const publish = dialog.getByRole("button", {
      name: "Опубликовать объявление",
      exact: true,
    });

    await title.fill("😀".repeat(161));
    await body.fill("Welcome to the event.");
    await publish.click();
    await expect(
      dialog.getByText(
        "Заголовок объявления не может быть длиннее 160 символов.",
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    expect(requests).toHaveLength(0);

    const rawTitle = `  ${"😀".repeat(160)}  `;
    const rawBody = "  Welcome <b>teams</b>.  ";
    const submittedTitle = rawTitle.trim();
    const submittedBody = rawBody.trim();
    await title.fill(rawTitle);
    await body.fill(rawBody);

    const preview = dialog.getByRole("region", {
      name: "Предпросмотр публикации",
    });
    await expect(preview.locator("strong")).toHaveText(submittedTitle);
    await expect(preview.locator("p").last()).toHaveText(submittedBody);
    await expect(preview.locator("b")).toHaveCount(0);
    expect(requests).toHaveLength(0);

    await publish.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "Не удалось подтвердить публикацию. Проверьте ленту событий перед повторной отправкой: объявление могло уже появиться.",
    );
    await expect(title).toHaveValue(rawTitle);
    await expect(body).toHaveValue(rawBody);
    await expect(publish).toBeEnabled();
    await expect(dialog.getByText("Объявление опубликовано.")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(title).toHaveValue(rawTitle);
    await expect(body).toHaveValue(rawBody);
    await expect(dialog.getByRole("alert")).toBeVisible();

    await publish.click();
    await successRequestReceived;
    await expect(publish).toBeDisabled();
    await expect(dialog.getByRole("status")).toHaveText("Публикуем...");
    await expect(dialog.getByText("Объявление опубликовано.")).toHaveCount(0);
    await expect(title).toHaveValue(rawTitle);
    await expect(body).toHaveValue(rawBody);
    expect(requests).toHaveLength(2);
    releaseSuccess();

    await expect(dialog.getByRole("status")).toHaveText(
      "Объявление опубликовано.",
    );
    await expect(title).toHaveValue("");
    await expect(body).toHaveValue("");
    await expect(publish).toBeDisabled();
    await dialog.getByRole("button", {
      name: "Отмена",
      exact: true,
    }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("status")).toHaveCount(0);
    await expect(publish).toBeEnabled();
    await expect(title).toHaveValue("");
    await expect(body).toHaveValue("");
    expect(requests).toHaveLength(2);
    expect(requests).toEqual([
      {
        title: submittedTitle,
        markdown: submittedBody,
      },
      {
        title: submittedTitle,
        markdown: submittedBody,
      },
    ]);
  },
);
