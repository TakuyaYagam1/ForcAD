import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";

const teamId = "0199f7c0-0000-7000-8000-000000000001";
const services = [
  {
    id: "0199f7c0-0000-7000-8000-000000000010",
    name: "Relay"
  },
  {
    id: "0199f7c0-0000-7000-8000-000000000011",
    name: "Certificate Store"
  },
  {
    id: "0199f7c0-0000-7000-8000-000000000012",
    name: "Mailbox"
  },
];

async function openTeamProfile(page: Page) {
  const runtime: Scoreboard["runtime"] = {
    phase: "running",
    practice: false,
    reset_pending: false,
    generation: 1,
    scheduled_start: "2026-01-01T00:00:00Z",
    can_start: false,
    can_start_practice: false,
    round: 12,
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
      round_start: 1_700,
      team_tasks: [],
    },
    teams: [{
      id: teamId,
      name: "Test Team",
      ip: "192.0.2.1",
      kind: "player",
      active: true,
      highlighted: false,
      logo_path: "",
    }],
    tasks: services,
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
      start_time: "2026-01-01T00:00:00Z",
      real_round: 12,
      game_running: true,
    },
    runtime,
  };
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/api/v1/events/ws", (connection) => {
    socket = connection;
  });
  await page.route("**/api/v1/client/**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/v1/client/scoreboard/": scoreboard,
      "/api/v1/client/status/": runtime,
      "/api/v1/client/config/": scoreboard.config,
    };
    return route.fulfill({
      json: responses[pathname] ?? [],
    });
  });

  const updateTasks = (tasks: Scoreboard["tasks"]) => {
    scoreboard.tasks = tasks;
    socket!.send(JSON.stringify({
      type: "init_scoreboard",
      payload: {
        data: scoreboard
      },
      timestamp: "2026-01-01T00:00:00Z",
    }));
  };

  await page.goto(`/team/${teamId}?demo=0`);
  const stage = page.locator(".service-viz-stage");
  const dialog = page.locator(".service-viz-fullscreen");
  await expect(stage.locator(".service-viz-card")).toHaveCount(3);
  await expect.poll(() => Boolean(socket)).toBe(true);

  return {
    stage,
    dialog,
    updateTasks,
  };
}

test("the fullscreen service follows its task ID and unlocks scrolling when removed", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "reduce"
  });
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (this.canvas.classList.contains("service-viz-fs-canvas")) {
        this.canvas.dataset.renderedLabel = text;
      }

      fillText.call(this, text, x, y, maxWidth);
    };
  });
  const { stage, dialog, updateTasks } = await openTeamProfile(page);

  const expectSelected = async (label: string) => {
    await expect(dialog).toHaveAttribute("aria-label", new RegExp(`^${label} — `));
    await expect(dialog.locator("canvas")).toHaveAttribute("data-rendered-label", label);
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  };
  const expectUnlocked = async () => {
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
  };

  await stage.locator(".service-viz-nav--next").press("Enter");
  await stage.locator(".service-viz-card.is-front").press("Enter");
  await expectSelected("Certificate Store");

  const renamed = {
    ...services[1],
    name: "Trust Store",
  };
  updateTasks([renamed, services[2]]);
  await expect(stage.locator(".service-viz-card")).toHaveCount(2);
  await expectSelected("Trust Store");
  await page.keyboard.press("ArrowRight");
  await expectSelected("Mailbox");

  updateTasks([renamed]);
  await expectUnlocked();
  await stage.locator(".service-viz-card.is-front").press("Enter");
  await expectSelected("Trust Store");

  updateTasks([]);
  await expect(stage).toHaveCount(0);
  await expectUnlocked();

  updateTasks([renamed]);
  await expect(stage.locator(".service-viz-card")).toHaveCount(1);
  await expectUnlocked();
});

test("the centered service stays clickable after the carousel shrinks across its seam", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "no-preference"
  });
  const { stage, dialog, updateTasks } = await openTeamProfile(page);
  const centered = stage.locator('.service-viz-card[data-front="true"]');
  await stage.locator(".service-viz-nav--prev").press("Enter");
  await expect(centered).toHaveAttribute("aria-label", /Mailbox/);

  updateTasks(services.slice(0, 2));
  await expect(stage.locator(".service-viz-card")).toHaveCount(2);
  await expect(centered).toHaveAttribute("aria-label", /Relay/);
  await centered.press("Enter");
  await expect(dialog).toHaveAttribute("aria-label", /^Relay — /);
});
