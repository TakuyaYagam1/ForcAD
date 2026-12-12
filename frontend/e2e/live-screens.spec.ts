import { expect, test, type Page } from "@playwright/test";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";

const attackerId = "0199f7c0-0000-7000-8000-000000000001";
const victimId = "0199f7c0-0000-7000-8000-000000000002";
const taskId = "0199f7c0-0000-7000-8000-000000000010";
const cycleStart = Date.parse("2026-01-01T00:00:00Z");
const board: Scoreboard = {
  state: {
    round: 12,
    round_start: cycleStart / 1_000,
    team_tasks: [attackerId, victimId].map((teamId, index) => ({
      team_id: teamId,
      task_id: taskId,
      status: 101,
      stolen: index === 0 ? 1 : 0,
      lost: index === 1 ? 1 : 0,
      score: 1_000 - index * 400,
      checks: 8,
      checks_passed: 8,
      message: "Published service status",
    })),
  },
  teams: [attackerId, victimId].map((id, index) => ({
    id,
    name: index === 0 ? "First Team" : "Second Team",
    ip: `192.0.2.${index + 1}`,
    kind: "player",
    highlighted: false,
    active: true,
    logo_path: "",
  })),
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
    start_time: "2026-01-01T00:00:00Z",
    real_round: 13,
    game_running: true,
  },
  runtime: {
    phase: "running",
    practice: false,
    reset_pending: false,
    generation: 4,
    scheduled_start: "2026-01-01T00:00:00Z",
    can_start: false,
    can_start_practice: false,
    round: 13,
    round_start: cycleStart / 1_000,
    paused_at: null,
    paused_seconds: 0,
    round_time: 60,
    round_waiting: false,
    results_pending: false,
  },
};
const capture = {
  id: `flag_stolen:${taskId}:${attackerId}`,
  kind: "flag_stolen",
  created_at: "2026-01-01T00:00:00Z",
  attacker_id: attackerId,
  attacker_name: "First Team",
  attacker_delta: 125,
  victim_id: victimId,
  victim_name: "Second Team",
  task_id: taskId,
  task_name: "Vault",
  flag_round: 11,
  capture_round: 13,
};

async function mockPublicScreen(page: Page, elapsed = 3_000, tasks = board.tasks, data = board) {
  await page.clock.setFixedTime(cycleStart + elapsed);
  await page.setViewportSize({
    width: 1920,
    height: 1080,
  });
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });
  await page.routeWebSocket("**/api/v1/events/ws", () => {});
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/v1/client/scoreboard/": {
        ...data,
        tasks
      },
      "/api/v1/client/status/": board.runtime,
      "/api/v1/client/config/": board.config,
      "/api/v1/client/events/": [capture],
      "/api/v1/client/first-blood/": [capture],
    };
    if (route.request().method() !== "GET" || !(path in responses)) {
      return route.abort();
    }

    return route.fulfill({
      json: responses[path],
    });
  });
}

async function expectScene(page: Page, id: string, scene: string) {
  const screen = page.locator("main#main-content");
  await expect(screen).toHaveAttribute("data-screen", id);
  await expect(screen).toHaveAttribute("data-scene", scene);
  await expect(screen).toBeVisible();
}

test("the public scoreboard opens interactive broadcast standings and selects a team", async ({ page }) => {
  await mockPublicScreen(page, 33_000);
  await page.goto("/");
  const broadcast = page.getByRole("link", {
    name: "Open live broadcast"
  });
  await expect(broadcast.locator("svg")).toHaveCount(1);
  await broadcast.click();
  await expectScene(page, "1", "nations");
  await expect(page).toHaveURL(/\/live\/screen\/1\?view=standings$/);

  const canvas = page.locator("canvas[data-screen-art]");
  const team = page.getByRole("button", {
    name: "View Second Team"
  });
  await expect(team).toBeVisible();
  await expect(team).toBeInViewport();
  await team.click();
  await expectScene(page, "1", "spotlight");
  await expect(canvas).toHaveAccessibleName("Team spotlight: Second Team");
  await expect(page).toHaveURL(new RegExp(`team=${victimId}$`));
  await expect(page.getByRole("navigation", {
    name: "Broadcast controls"
  })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expectScene(page, "1", "nations");

  await page.setViewportSize({
    width: 390,
    height: 844
  });
  const mobileTeam = page.getByRole("button", {
    name: "View First Team"
  });
  await mobileTeam.focus();
  await mobileTeam.press("Enter");
  await expect(page.getByRole("heading", {
    name: "First Team",
    exact: true
  })).toBeVisible();
  await page.goBack();
  await expectScene(page, "1", "nations");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
});

test("each live URL keeps its assigned scene across time and auxiliary URLs ignore team selection", async ({ page }) => {
  await mockPublicScreen(page);
  await page.setViewportSize({
    width: 960,
    height: 540
  });
  for (const [id, scene] of [
    ["1", "nations"],
    ["2", "services"],
    ["3", "carousel"],
    ["4", "flags"],
    ["5", "services"],
    ["6", "carousel"],
    ["7", "flags"],
    ["137", "services"],
    ["9007199254740995", "services"],
  ]) {
    await page.clock.setFixedTime(cycleStart + 14_999);
    const query = id === "1" ? "" : `?view=standings&team=${victimId}`;
    await page.goto(`/live/screen/${id}${query}`);
    for (const elapsed of [14_999, 15_000, 30_000, 45_000]) {
      await page.clock.setFixedTime(cycleStart + elapsed);
      await expectScene(page, id, scene);
      const art = page.locator("canvas[data-screen-art]");
      await expect(art).toHaveAttribute("data-screen-art", scene);
      await expect(page.locator(".screen-loop")).toHaveCount(0);
    }
  }
});

test("country changes animate on service screens and respect reduced motion", async ({ page }) => {
  await mockPublicScreen(page, 14_000);
  await page.emulateMedia({
    reducedMotion: "no-preference"
  });
  // Freeze the animation independently of the match clock, which selects the country.
  await page.addInitScript(() => {
    performance.now = () => Number(document.documentElement?.dataset.testTime ?? 0);
  });

  const sample = (time: number) => page.locator("canvas[data-screen-art]").evaluate(async (canvas: HTMLCanvasElement, ms) => {
    document.documentElement.dataset.testTime = String(ms);
    const context = canvas.getContext("2d")!;
    const fillText = context.fillText;
    const names: string[] = [];
    let serviceY = 0;
    return new Promise<{
      names: string[];
      serviceY: number;
      score: string;
      opacity: number
    }>((resolve) => {
      context.fillText = function (value, x, y, maxWidth) {
        fillText.call(context, value, x, y, maxWidth);
        if (/^(FIRST|SECOND) TEAM$/.test(value) && context.textAlign === "left") {
          names.push(value);
        }

        if (value === "VAULT" && context.textBaseline === "middle") {
          serviceY = context.getTransform().transformPoint({
            x,
            y
          }).y;
        }

        if (value.endsWith(" PTS") && context.textAlign === "right") {
          context.fillText = fillText;
          resolve({
            names,
            serviceY,
            score: value,
            opacity: context.globalAlpha
          });
        }
      };
    });
  }, time);

  for (const id of ["2", "5"]) {
    await page.clock.setFixedTime(cycleStart + 14_000);
    await page.setViewportSize(id === "2" ? {
      width: 1280,
      height: 720
    } : {
      width: 390,
      height: 844
    });
    await page.goto(`/live/screen/${id}`);
    const art = page.locator("canvas[data-screen-art]");
    await expect(page.locator(".screen-art canvas")).toHaveCount(1);
    await expect(art).toHaveAccessibleName(/^Services & teams: /);
    const before = await art.getAttribute("aria-label");
    await page.evaluate(() => document.fonts.ready);
    await page.clock.setFixedTime(cycleStart + 15_100);
    await expect(art).not.toHaveAttribute("aria-label", before!);
    await expectScene(page, id, "services");
    const start = await sample(0);
    const middle = await sample(350);
    const end = await sample(800);
    expect(start.score).not.toEqual(end.score);
    expect(middle.opacity).toBeGreaterThan(0);
    expect(middle.opacity).toBeLessThan(start.opacity);
    expect(end.opacity).toEqual(start.opacity);
    expect(start.serviceY).toBeGreaterThan(0);
    expect(middle.serviceY).toEqual(start.serviceY);
    expect(end.serviceY).toEqual(start.serviceY);
    if (id === "2") {
      expect(start.names).toEqual([before!.split(": ")[1].toUpperCase()]);
      expect(middle.names).toHaveLength(1);
      expect(end.names).toHaveLength(1);
      expect(end.names).not.toEqual(start.names);
    }

    await page.emulateMedia({
      reducedMotion: "reduce"
    });
    await page.clock.setFixedTime(cycleStart + 30_100);
    await expect(art).toHaveAttribute("aria-label", before!);
    expect(await sample(1200)).toEqual(start);
    await page.emulateMedia({
      reducedMotion: "no-preference"
    });
  }
});

test("the service carousel reaches later services and the flag-only screen has no standings or timer", async ({ page }) => {
  const tasks = ["Vault", "Relay", "Gateway", "Registry", "Storage"].map((name, index) => ({
    id: index === 0 ? taskId : `0199f7c0-0000-7000-8000-00000000001${index}`,
    name,
  }));
  await mockPublicScreen(page, 0, tasks);
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, maxWidth) {
      if (this.canvas.matches("canvas[data-screen-art]")) {
        if (["VAULT", "RELAY", "GATEWAY", "REGISTRY", "STORAGE"].includes(value)) {
          this.canvas.dataset.frontService = value;
        }

        if (/ROUND|STANDINGS|FIRST BLOOD/.test(value)) {
          this.canvas.dataset.extraPanel = value;
        }
      }

      if (maxWidth === undefined) {
        fillText.call(this, value, x, y);
      } else {
        fillText.call(this, value, x, y, maxWidth);
      }
    };
  });

  await page.goto("/live/screen/3");
  const canvas = page.locator("canvas[data-screen-art]");
  await expect(canvas).toHaveAttribute("data-front-service", "VAULT");
  await page.clock.setFixedTime(cycleStart + 18_100);
  await expect(canvas).toHaveAttribute("data-front-service", "STORAGE");
  await expect(canvas).not.toHaveAttribute("data-extra-panel");

  await page.clock.setFixedTime(cycleStart + 2_000);
  await page.goto("/live/screen/4");
  await expect(canvas).toHaveAccessibleName("Flag circle");
  await expect(page.locator("[data-capture]")).toHaveAttribute("data-from", victimId);
  await expect(page.locator("[data-capture]")).toHaveAttribute("data-to", attackerId);
  await expect(canvas).not.toHaveAttribute("data-front-service");
  await expect(canvas).not.toHaveAttribute("data-extra-panel");
  await expect(page.getByRole("button")).toHaveCount(0);
});

test("reduced motion rotates Zenit stills and countries without requesting video", async ({ page }) => {
  const names = ["ID", "Rescue", "Skills", "Storm", "Health"];
  const tasks = names.map((name, index) => ({
    id: index === 0 ? taskId : `0199f7c0-0000-7000-8000-00000000001${index}`,
    name,
  }));
  await mockPublicScreen(page, 0, tasks);
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  const requests: string[] = [];
  page.on("request", request => {
    if (request.url().endsWith(".mp4")) {
      requests.push(request.url());
    }
  });
  await page.addInitScript(() => {
    performance.now = () => Number(document.documentElement.dataset.testTime ?? 0);
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, maxWidth) {
      if (this.canvas.dataset.screenArt === "carousel" && /^(ID|RESCUE|SKILLS|STORM|HEALTH)$/.test(value)) {
        this.canvas.dataset.frontService = value;
      }

      fillText.call(this, value, x, y, maxWidth);
    };
  });
  const canvas = page.locator("canvas[data-screen-art]");
  for (const id of [2, 3]) {
    await page.goto(`/live/screen/${id}`);
    await expect(canvas).toBeVisible();
    if (id === 3) {
      await expect(canvas).toHaveAttribute("data-front-service", "ID");
    }

    const title = await canvas.getAttribute("aria-label");
    await page.evaluate(() => {
      document.documentElement.dataset.testTime = "15001";
    });
    if (id === 2) {
      await expect(canvas).not.toHaveAttribute("aria-label", title!);
    } else {
      await expect(canvas).toHaveAttribute("data-front-service", "RESCUE");
    }
  }
  expect(requests).toEqual([]);
});

test("narrow broadcast layouts keep the last country reachable and the title readable", async ({ page }) => {
  const teams = Array.from({
    length: 20,
  }, (_, index) => ({
    ...board.teams[0],
    id: `0199f7c0-0000-7000-8000-0000000001${String(index).padStart(2, "0")}`,
    name: index === 0 ? "United Arab Emirates" : `Team ${index + 1}`,
  }));
  await mockPublicScreen(page, 0, board.tasks, {
    ...board,
    teams,
    state: {
      ...board.state,
      team_tasks: [],
    },
  });
  await page.goto("/live/screen/1");
  for (const [width, height] of [[320, 740], [390, 844], [768, 1024]]) {
    await page.setViewportSize({
      width,
      height,
    });
    const rows = page.locator(".screen-board__row");
    await expect(rows).toHaveCount(20);
    await page.evaluate(() => document.fonts.ready);
    const title = page.locator(".screen-header h1");
    expect(await title.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    const deck = page.locator(".screen-portrait__deck, .screen-totem__deck");
    await deck.evaluate(el => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(rows.last()).toBeInViewport({
      ratio: 0.98,
    });
  }
});

test("invalid screen IDs render a recoverable fallback without redirecting the requested URL", async ({ page }) => {
  await mockPublicScreen(page);
  for (const id of ["0", "-1", "1.5", "abc", "01"]) {
    await page.goto(`/live/screen/${id}`);
    expect(new URL(page.url()).pathname).toBe(`/live/screen/${id}`);
    const main = page.locator("main#main-content");
    await expect(main.getByRole("heading", {
      name: "Invalid screen number",
    })).toBeVisible();
    await expect(main).not.toHaveAttribute("data-screen");
    await expect(main).not.toHaveAttribute("data-scene");
    await expect(main.locator('a[href="/live/screen/1"]')).toBeVisible();
  }
  await page.locator('main a[href="/live/screen/1"]').click();
  await expectScene(page, "1", "nations");
});

test("broadcast stays mounted at kiosk sizes and leaves /live usable", async ({ page }) => {
  await mockPublicScreen(page, 2_000);
  await page.goto("/live/screen/1");
  await expectScene(page, "1", "nations");
  const canvas = page.locator("canvas[data-screen-art]");
  await expect(canvas).toBeVisible();
  const transfer = page.locator(".screen-art__description[data-capture]");
  await expect(transfer).toHaveCount(1);
  await expect(transfer).toHaveAttribute("data-from", victimId);
  await expect(transfer).toHaveAttribute("data-to", attackerId);
  await expect(transfer).toContainText("Second Team");
  await expect(transfer).toContainText("First Team");
  await expect(transfer).toContainText("Vault");

  for (const viewport of [{
    width: 1920,
    height: 1080,
  }, {
    width: 3840,
    height: 2160,
  }, {
    width: 1080,
    height: 1920,
  }, {
    width: 2048,
    height: 256,
  }, {
    width: 256,
    height: 2048,
  }]) {
    await page.setViewportSize(viewport);
    await expect(canvas).toBeInViewport({
      ratio: 1,
    });
    await expect.poll(() => page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
    }))).toEqual(viewport);
    // Sample the rendered image, so an empty canvas or a single background fill fails.
    await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => {
      const sample = document.createElement("canvas");
      sample.width = 128;
      sample.height = 128;
      const context = sample.getContext("2d")!;
      context.drawImage(element, 0, 0, 128, 128);
      const pixels = context.getImageData(0, 0, 128, 128).data;
      const colors = new Set<number>();
      for (let offset = 0; offset < pixels.length; offset += 4) {
        colors.add((pixels[offset] << 16) | (pixels[offset + 1] << 8) | pixels[offset + 2]);
      }
      return colors.size;
    })).toBeGreaterThan(24);
  }

  // Time changes update live data without remounting or changing the scene.
  await page.setViewportSize({
    width: 1920,
    height: 1080
  });
  await expect(page.locator("main#main-content")).toHaveAttribute("data-format", "widescreen");
  await canvas.evaluate((el) => {
    (el as HTMLCanvasElement & {
      __widescreenPersistent?: boolean
    }).__widescreenPersistent = true;
  });
  await page.clock.setFixedTime(cycleStart + 18_000);
  await expectScene(page, "1", "nations");
  await expect(canvas).toBeVisible();
  expect(await canvas.evaluate((el) => (el as HTMLCanvasElement & {
    __widescreenPersistent?: boolean
  }).__widescreenPersistent)).toBe(true);

  await page.clock.setFixedTime(cycleStart + 33_000);
  await expectScene(page, "1", "nations");
  await expect(canvas).toBeVisible();
  expect(await canvas.evaluate((el) => (el as HTMLCanvasElement & {
    __widescreenPersistent?: boolean
  }).__widescreenPersistent)).toBe(true);

  for (const [id, scene] of [["2", "services"], ["3", "carousel"], ["4", "flags"]]) {
    await page.goto(`/live/screen/${id}`);
    for (const viewport of [
      {
        width: 2048,
        height: 256
      },
      {
        width: 256,
        height: 2048
      },
      {
        width: 150,
        height: 900
      },
    ]) {
      await page.setViewportSize(viewport);
      await expectScene(page, id, scene);
      await expect(canvas).toBeInViewport({
        ratio: 1
      });
      await expect.poll(() => page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      }))).toEqual(viewport);
      if (id !== "2") {
        await expect(canvas).toHaveAttribute("data-part", "full");
        await expect(page.locator(".screen-header, .screen-rail, .screen-profile, .screen-standings-list")).toHaveCount(0);
      } else {
        await expect(canvas).toHaveAttribute("data-part", "stage");
        await expect(page.locator(".screen-profile")).toBeVisible();
      }
    }
  }

  await page.goto("/live");
  await expect(page.getByRole("searchbox")).toBeVisible();
  await expect(page.getByRole("button", {
    name: /First Blood only/,
  })).toBeVisible();
  await expect(page.getByRole("region", {
    name: "Recent competition events",
  })).toContainText("Vault");
});
