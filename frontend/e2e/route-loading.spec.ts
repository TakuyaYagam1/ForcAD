import { expect, test, type Route } from "@playwright/test";
import { createE2EContext } from "./support";

const scoreboardChunk = /\/assets\/ScoreboardPage-[^/]+\.js$/;
const entryChunk = /\/assets\/index-[^/]+\.js$/;

test("the first load shows the branded screen before the app starts", async ({ page }) => {
  await page.setViewportSize({
    width: 390,
    height: 844,
  });
  await page.emulateMedia({
    reducedMotion: "reduce"
  });
  let releaseEntry!: () => void;
  const entryGate = new Promise<void>((resolve) => {
    releaseEntry = resolve;
  });

  await page.route(entryChunk, async (route) => {
    await entryGate;
    await route.continue();
  });

  try {
    await page.goto("/", {
      waitUntil: "commit"
    });
    const boot = page.locator(".page-loader--boot");
    await expect(boot.getByRole("status")).toHaveText("Loading page…");
    const mark = boot.locator(".page-loader__mark");
    await expect.poll(() => mark.evaluate((image: HTMLImageElement) => new URL(image.currentSrc, document.baseURI).pathname))
      .toBe("/brand/gcc-mark.svg");
    await expect(mark).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    releaseEntry();
    await expect(boot).toHaveCount(0);
    await expect(page.getByRole("heading", {
      name: "Team standings",
      exact: true,
    })).toBeVisible();
  } finally {
    releaseEntry();
  }
});

test("a lazy route announces loading while its page chunk is pending", async ({ browser }) => {
  const context = await createE2EContext(browser);
  const page = await context.newPage();
  let releaseChunk!: () => void;
  const chunkGate = new Promise<void>((resolve) => {
    releaseChunk = resolve;
  });

  try {
    await page.route(scoreboardChunk, async (route) => {
      await chunkGate;
      await route.continue();
    });
    await page.goto("/teams");
    await page.getByRole("navigation").getByRole("link", {
      name: "Scoreboard",
      exact: true,
    }).click();
    const loading = page.getByRole("main").getByRole("status");
    await expect(loading).toHaveAttribute("aria-busy", "true");
    await expect(loading).toHaveText("Loading page…");
    await expect(loading.locator(".page-loader__mark")).toHaveAttribute("src", "/brand/gcc-loader.svg");
    await expect(page.getByRole("banner").getByRole("progressbar")).toBeInViewport();
    releaseChunk();
    await expect(page.getByRole("heading", {
      name: "Team standings",
      exact: true
    }))
      .toBeVisible();
  } finally {
    releaseChunk();
    await context.close();
  }
});

test("the highlight scans the logo from left to right and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "no-preference"
  });
  await page.goto("/brand/gcc-loader.svg");
  const highlight = page.locator(".highlight");
  await expect(highlight).toHaveCSS("animation-name", "loading-logo-scan");
  await expect(highlight).toHaveCSS("animation-duration", "1.65s");
  const clips = await highlight.evaluate((element) => {
    const [animation] = element.getAnimations();
    animation.pause();
    return [297, 990].map((time) => {
      animation.currentTime = time;
      return getComputedStyle(element).clipPath.replace(/\b0(?:px|%)/g, "0");
    });
  });
  expect(clips).toEqual(["inset(0 76% 0 0)", "inset(0 0 0 76%)"]);

  await page.emulateMedia({
    reducedMotion: "reduce"
  });
  await expect(highlight).toHaveCSS("display", "none");
});

test("the standings show the matching loader until the initial data arrives", async ({ page }) => {
  await page.routeWebSocket("**/api/v1/events/ws", () => {});
  let releaseSnapshot!: () => void;
  const snapshotGate = new Promise<void>((resolve) => {
    releaseSnapshot = resolve;
  });

  await page.route("**/api/v1/client/scoreboard/", async (route) => {
    await snapshotGate;
    await route.continue();
  });

  try {
    await page.goto("/");
    const loading = page.locator(".page-loader").filter({
      hasText: "Loading standings…"
    });
    await expect(loading).toBeVisible();
    releaseSnapshot();
    await expect(loading).toHaveCount(0);
    await expect(page.locator(".scoreboard-table")).toBeVisible();
  } finally {
    releaseSnapshot();
  }
});

test("a failed lazy route offers an accessible retry action", async ({ browser }) => {
  const context = await createE2EContext(browser);
  const page = await context.newPage();
  const failChunk = (route: Route) => {
    return route.fulfill({
      status: 503,
      headers: {
        "cache-control": "no-store"
      },
      contentType: "application/javascript",
      body: "throw new Error('Route chunk unavailable');",
    })
  };

  try {
    await page.route(scoreboardChunk, failChunk);
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("The page could not be loaded");
    await expect(page.getByRole("button", {
      name: "Reload page"
    }))
      .toBeVisible();
    await page.unroute(scoreboardChunk, failChunk);
    await page.getByRole("button", {
      name: "Reload page"
    }).click();
    await expect(page.getByRole("heading", {
      name: "Team standings",
      exact: true
    }))
      .toBeVisible();
  } finally {
    await context.close();
  }
});
