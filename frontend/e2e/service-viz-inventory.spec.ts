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

const zenit = ["Zenit ID", "Rescue", "Skills", "Storm", "Health"].map((name, index) => ({
  id: `0199f7c0-0000-7000-8000-00000000002${index}`,
  name,
}));

function zenitValues(status = 101, score = 100) {
  return zenit.map((task, index) => ({
    team_id: teamId,
    task_id: task.id,
    status: index === 0 ? status : 103,
    score,
    stolen: 0,
    lost: 0,
    checks: 10,
    checks_passed: 9,
    message: null,
  }));
}

async function openTeamProfile(
  page: Page,
  tasks = services,
  values: Scoreboard["state"]["team_tasks"] = [],
) {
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
      team_tasks: values,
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
    tasks,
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

  const updateTasks = (tasks: Scoreboard["tasks"], cells = scoreboard.state.team_tasks) => {
    scoreboard.state.team_tasks = cells;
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
  await expect(stage.locator(".service-viz-card")).toHaveCount(tasks.length);
  await expect.poll(() => Boolean(socket)).toBe(true);

  return {
    stage,
    dialog,
    updateTasks,
  };
}

test("fullscreen keeps keyboard focus, steps once per arrow and returns focus to the opener", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "reduce"
  });
  const { stage, dialog, updateTasks } = await openTeamProfile(page);
  const opener = stage.locator(".service-viz-card").first();
  const close = dialog.locator(".service-viz-fs-close");
  await opener.press("Enter");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.locator(".service-viz-nav--next")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.locator(".service-viz-nav--prev")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(dialog).toHaveAttribute("aria-label", /^Mailbox — /);
  await page.keyboard.press("ArrowRight");
  await expect(dialog).toHaveAttribute("aria-label", /^Relay — /);
  await page.keyboard.press("ArrowRight");
  await expect(dialog).toHaveAttribute("aria-label", /^Certificate Store — /);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();

  updateTasks([services[0]]);
  await expect(stage.locator(".service-viz-card")).toHaveCount(1);
  await opener.press("Enter");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await close.press("Enter");
  await expect(opener).toBeFocused();
});

test("closing fullscreen skips the opener if it rotated behind the active service", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  const { stage, dialog } = await openTeamProfile(page, zenit.slice(0, 4));
  const cards = stage.locator(".service-viz-card");
  await cards.first().press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(dialog).toHaveAttribute("aria-label", /^Skills — /);
  await page.keyboard.press("Escape");
  await expect(cards.first()).toHaveAttribute("tabindex", "-1");
  await expect(cards.nth(2)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(cards.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveAttribute("aria-label", /^Zenit ID — /);
});

test("the six-service carousel moves focus off a card that rotates out of view", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  const { stage } = await openTeamProfile(page, [...zenit, services[0]]);
  const cards = stage.locator(".service-viz-card");
  await cards.first().focus();
  for (let step = 0; step < 3; step++) {
    await page.keyboard.press("ArrowRight");
  }
  await expect(cards.first()).toHaveAttribute("tabindex", "-1");
  await expect(cards.nth(3)).toBeFocused();
});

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

async function openZenit(page: Page, status = 101) {
  const profile = await openTeamProfile(page, zenit, zenitValues(status));
  await profile.stage.scrollIntoViewIfNeeded();
  return profile;
}

test("Zenit keeps playback through score changes and fullscreen, replacing only the active clip on status changes", async ({ page }) => {
  const supportsAvc = await page.evaluate(() => document.createElement("video").canPlayType('video/mp4; codecs="avc1.4D401F"'));
  test.skip(!supportsAvc, "This Chromium build cannot decode H.264 video.");
  const { stage, dialog, updateTasks } = await openZenit(page);
  const video = page.locator(".service-viz-carousel video");
  await expect(video).toHaveCount(1);
  await expect(video).toHaveAttribute("src", /\/id_ok(?:-[\w-]+)?\.mp4/);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await expect(video).toHaveAttribute("data-running", "true");
  await expect(video).toHaveCSS("filter", "none");
  await expect(stage.locator(".service-viz-card:not(.is-front) .service-viz-screen > img").first()).toHaveCSS("filter", /blur/);
  const original = await video.elementHandle();
  const position = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  updateTasks(zenit, zenitValues(101, 537));
  await expect(stage.locator(".is-front .service-viz-footer-metrics")).toContainText("537");
  await stage.locator(".service-viz-card.is-front").click();
  await expect(dialog).toHaveAttribute("aria-label", "Zenit ID — UP");
  expect(await video.evaluate((el, previous) => el === previous, original)).toBe(true);
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(position);

  updateTasks(zenit, zenitValues(104));
  await expect(dialog).toHaveAttribute("aria-label", "Zenit ID — DOWN");
  await expect(video).toHaveAttribute("src", /\/id_down(?:-[\w-]+)?\.mp4/);
  await page.keyboard.press("Escape");
  await stage.locator(".service-viz-card").nth(1).click();
  await expect(video).toHaveCount(1);
  await expect(video).toHaveAttribute("src", /\/rescue_corrupt(?:-[\w-]+)?\.mp4/);
  await expect(stage.locator(".service-viz-card.is-front")).toContainText("MUMBLE");
});

test("checker errors and unknown status never show a misleading Zenit clip", async ({ page }) => {
  const { stage, updateTasks } = await openZenit(page, 110);
  const selected = stage.locator(".service-viz-card.is-front");
  await expect(selected).toContainText("CHECKER FAILED");
  const noise = stage.locator(".service-viz-noise");
  await expect(noise).toHaveText("CHECKER FAILED");
  await expect.poll(() => noise.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const pixels = canvas.getContext("2d")!.getImageData(0, 0, 32, 32).data;
    return new Set(pixels).size;
  })).toBeGreaterThan(100);
  await expect(stage.locator("video")).toHaveCount(0);
  updateTasks(zenit, zenitValues(999));
  await expect(selected).toContainText("NO STATUS");
  await expect(noise).toHaveCount(0);
  await expect(stage.locator("video")).toHaveCount(0);
});

test("reduced motion uses the selected poster without downloading MP4s", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "reduce"
  });
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(".mp4")) {
      requests.push(request.url());
    }
  });
  const { stage } = await openZenit(page);
  const poster = stage.locator(".service-viz-card.is-front .service-viz-screen img");
  await expect(poster).toHaveAttribute("src", /\/id_ok(?:-[\w-]+)?\.webp/);
  await stage.locator(".service-viz-card").last().click();
  await expect(poster).toHaveAttribute("src", /\/health_mumble(?:-[\w-]+)?\.webp/);
  await expect(poster).toBeVisible();
  await expect.poll(() => poster.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(requests).toEqual([]);
});

test("a failed video request leaves the status poster and service navigation available", async ({ page }) => {
  await page.route(/\.mp4(?:\?|$)/, (route) => route.abort());
  const failed = page.waitForEvent("requestfailed", (request) => request.url().includes(".mp4"));
  const { stage } = await openZenit(page);
  await failed;
  const poster = stage.locator(".service-viz-card.is-front .service-viz-screen img");
  await expect(poster).toHaveAttribute("src", /\/id_ok(?:-[\w-]+)?\.webp/);
  await expect(poster).toBeVisible();
  await expect.poll(() => poster.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await stage.locator(".service-viz-nav--next").click();
  await expect(poster).toHaveAttribute("src", /\/rescue_corrupt(?:-[\w-]+)?\.webp/);
});

test("auto rotation follows media completion, even after a slow playback or a shared failure change", async ({ page }) => {
  const supportsAvc = await page.evaluate(() => document.createElement("video").canPlayType('video/mp4; codecs="avc1.4D401F"'));
  test.skip(!supportsAvc, "This Chromium build cannot decode H.264 video.");
  await page.clock.install();
  const { stage, updateTasks } = await openZenit(page, 102);
  const video = page.locator(".service-viz-carousel video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  const first = await video.elementHandle();
  await video.evaluate((v: HTMLVideoElement) => v.pause());
  await expect(video).toHaveCSS("filter", /blur/);
  await page.clock.fastForward(45_000);
  await expect(video).toHaveAttribute("src", /\/id_mumble/);
  updateTasks(zenit, zenitValues(103));
  await expect(stage.locator(".is-front .service-viz-footer-status")).toHaveText("MUMBLE");
  expect(await video.evaluate((el, previous) => el === previous, first)).toBe(true);
  await video.evaluate(async (v: HTMLVideoElement) => {
    v.currentTime = v.duration - 0.3;
    await v.play();
  });
  await expect(video).toHaveAttribute("src", /\/rescue_corrupt/);
  await expect(stage.locator("video")).toHaveCount(1);
});

for (const id of [2, 3]) {
  test(`broadcast screen ${id} paints live video and only advances after its last frame`, async ({ page }) => {
    const supportsAvc = await page.evaluate(() => document.createElement("video").canPlayType('video/mp4; codecs="avc1.4D401F"'));
    test.skip(!supportsAvc, "This Chromium build cannot decode H.264 video.");
    await page.addInitScript(() => {
      const prototype = CanvasRenderingContext2D.prototype;
      const drawImage = prototype.drawImage;
      prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: [CanvasImageSource, ...number[]]) {
        const image = args[0];
        if (image instanceof HTMLVideoElement && this.canvas.hasAttribute("data-screen-art")) {
          this.canvas.dataset.film = image.currentSrc;
          if (image.currentTime > 0.1 && image.currentSrc.includes("id_ok") && !image.seeking) {
            this.canvas.dataset.started = "true";
            if (this.canvas.dataset.complete === "yes" && image.currentTime < image.duration - 1) {
              image.currentTime = image.duration - 0.4;
            }
          }
        }

        Reflect.apply(drawImage, this, args);
      };
    });
    await openZenit(page);
    await page.goto(`/live/screen/${id}?demo=0`);
    const canvas = page.locator("canvas[data-screen-art]");
    await expect(canvas).toHaveAttribute("data-started", "true");
    await expect(canvas).toHaveAttribute("data-film", /\/id_ok/);
    await canvas.evaluate((element) => {
      element.dataset.complete = "yes";
    });
    await expect(canvas).toHaveAttribute("data-film", /\/rescue_corrupt/);
  });
}
