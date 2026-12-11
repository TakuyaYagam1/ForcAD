import { expect, test, type Page } from "@playwright/test";
import { loginAsAdmin } from "./support";

interface RoundMarkerSample {
  elapsedMs: number;
  progress: number;
}

declare global {
  interface Window {
    roundMarkerMaxGapPx?: number;
    roundMarkerSamples?: RoundMarkerSample[];
  }
}

async function recordRoundMarker(page: Page) {
  await page.addInitScript(() => {
    let startedAt: number | null = null;
    let maxGapPx = 0;
    const samples: RoundMarkerSample[] = [];
    const sample = (timestamp: number) => {
      const track = document.querySelector(".header-progress [role=progressbar]");
      const marker = track?.querySelector(".round-head")?.getBoundingClientRect();
      const fill = track?.querySelector(".round-track-progress")?.getBoundingClientRect();
      if (track && marker && fill) {
        startedAt ??= timestamp;
        const elapsedMs = timestamp - startedAt;
        const trackBox = track.getBoundingClientRect();
        const center = marker.left + marker.width / 2;
        maxGapPx = Math.max(maxGapPx, Math.abs(center - fill.right));
        samples.push({
          elapsedMs,
          progress: (center - trackBox.left) / trackBox.width,
        });
        if (elapsedMs >= 2100) {
          window.roundMarkerMaxGapPx = maxGapPx;
          window.roundMarkerSamples = samples;
          return;
        }
      }

      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

async function expectContinuousMotion(page: Page) {
  await expect.poll(async () => {
    return page.evaluate(() => {
      return window.roundMarkerSamples?.length ?? 0
    });
  }).toBeGreaterThan(0);

  const samples = await page.evaluate(() => {
    return window.roundMarkerSamples ?? []
  });
  const sampleAt = (elapsedMs: number) => {
    return samples.find((sample) => {
      return sample.elapsedMs >= elapsedMs
    });
  };
  for (const [startAt, middleAt, endAt] of [
    [100, 450, 800],
    [1100, 1450, 1800],
  ] as const) {
    const start = sampleAt(startAt);
    const middle = sampleAt(middleAt);
    const end = sampleAt(endAt);
    expect(start).toBeDefined();
    expect(middle).toBeDefined();
    expect(end).toBeDefined();
    expect(middle!.progress).toBeGreaterThan(start!.progress);
    expect(end!.progress).toBeGreaterThan(middle!.progress);
    // The demo round lasts 120 seconds. Measure travel against the same
    // frame timestamps used to observe it, not against the ARIA update tick.
    const expectedTravel = (end!.elapsedMs - start!.elapsedMs) / 120_000;
    expect(Math.abs(end!.progress - start!.progress - expectedTravel)).toBeLessThan(0.001);
  }

  const maxGapPx = await page.evaluate(() => {
    return window.roundMarkerMaxGapPx ?? Infinity;
  });
  expect(maxGapPx).toBeLessThan(1);
}

async function markerX(page: Page) {
  const box = await page.locator(".header-progress .round-head").boundingBox();
  expect(box).not.toBeNull();
  return box!.x + box!.width / 2;
}

test("the fill and marker share the same position throughout the round and after resizing", async ({ page }) => {
  await page.goto("/rules");
  const fill = page.locator(".header-progress .round-track-progress");
  await expect(fill.locator(".round-head")).toBeVisible();
  await expect(page.locator(".header-progress .round-tick")).toHaveCount(0);

  for (const width of [1440, 1920, 390]) {
    await page.setViewportSize({
      width,
      height: 900,
    });
    const samples = await fill.evaluate((element) => {
      const marker = element.querySelector(".round-head")!;
      const track = element.parentElement!;
      const [animation] = element.getAnimations();
      const duration = Number(animation.effect!.getTiming().duration);
      animation.pause();
      return [0, 0.21, 0.77, 0.99].map((progress) => {
        animation.currentTime = duration * progress;
        const trackBox = track.getBoundingClientRect();
        const markerBox = marker.getBoundingClientRect();
        const center = markerBox.left + markerBox.width / 2;
        return {
          gapPx: Math.abs(center - element.getBoundingClientRect().right),
          offsetPx: Math.abs(center - trackBox.left - trackBox.width * progress),
        };
      });
    });

    for (const { gapPx, offsetPx } of samples) {
      expect(gapPx).toBeLessThan(1);
      expect(offsetPx).toBeLessThan(1);
    }
  }
});

test("the public round timer keeps ticking across sections and team profiles", async ({ page }) => {
  await page.goto("/teams?demo=1");
  const header = page.getByRole("banner");
  const progress = header.getByRole("progressbar");
  const time = header.locator(".round-timer strong");
  await expect(progress).toBeInViewport();
  await expect(time).toHaveText(/^\d{2}:\d{2}$/);

  await page.locator("a.team-card").first().click();
  await expect(page).toHaveURL(/\/team\/[^/]+$/);
  await expect(progress).toBeInViewport();

  for (const name of ["Правила", "События", "Скорборд", "Команды"]) {
    const link = header.getByRole("link", {
      name,
      exact: true,
    });
    await link.click();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(progress).toBeInViewport();
    await expect(time).toHaveText(/^\d{2}:\d{2}$/);
  }

  await expect(time).not.toHaveText(await time.innerText());
});

test("the round marker follows time from entry and reload", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "no-preference",
  });
  await recordRoundMarker(page);
  await page.goto("/?demo=1");
  await expectContinuousMotion(page);

  await page.reload();
  await expectContinuousMotion(page);
  const time = page.locator(".header-progress .round-timer strong");
  await expect(time).not.toHaveText(await time.innerText());

  await page.locator(".demo-panel").getByRole("button", {
    name: "До старта",
    exact: true,
  }).click();
  await expect(page.locator(".header-progress .round-head")).toHaveCount(0);
});
test("the marker catches up to the clock after its animation is throttled", async ({ page }) => {
  await page.clock.install();
  await page.emulateMedia({
    reducedMotion: "no-preference",
  });
  await page.goto("/?demo=1");
  const fill = page.locator(".header-progress .round-track-progress");
  const time = page.locator(".header-progress .round-timer strong");
  await expect(fill).toBeVisible();
  await fill.evaluate((element) => {
    element.getAnimations()[0]?.pause();
  });

  await page.clock.fastForward(56_000);
  await expect.poll(async () => {
    const [minutes, seconds] = (await time.innerText()).split(":").map(Number);
    const trackBox = await page.locator(".header-progress .round-track").boundingBox();
    const markerBox = await fill.locator(".round-head").boundingBox();
    if (!trackBox || !markerBox) {
      return Infinity;
    }

    const progress = (markerBox.x + markerBox.width / 2 - trackBox.x) / trackBox.width;
    return Math.abs(progress - Math.min((minutes * 60 + seconds) / 120, 1));
  }).toBeLessThan(0.03);
});


test("the marker resets at a round boundary and pauses, resumes, and reduces motion", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "no-preference",
  });
  await page.goto("/?demo=1");
  const marker = page.locator(".header-progress .round-head");
  await expect(marker).toBeVisible();

  const beforeRound = await markerX(page);
  await page.locator(".demo-panel").getByRole("button", {
    name: "Новое событие",
    exact: true,
  }).click();
  await expect.poll(() => {
    return markerX(page)
  }).toBeLessThan(beforeRound);
  const roundStart = await markerX(page);
  await page.waitForTimeout(250);
  expect(await markerX(page)).toBeGreaterThanOrEqual(roundStart);

  await loginAsAdmin(page, {
    username: "demo",
    password: "demo",
  });
  const pause = page.getByRole("button", {
    name: "Приостановить",
    exact: true,
  });
  await expect(pause).toBeVisible();
  await pause.click();
  await expect(page.getByRole("button", {
    name: "Продолжить",
    exact: true,
  })).toBeVisible();
  const pausedX = await markerX(page);
  await page.waitForTimeout(500);
  expect(await markerX(page)).toBe(pausedX);

  await page.getByRole("button", {
    name: "Продолжить",
    exact: true,
  }).click();
  const resumedX = await markerX(page);
  await page.waitForTimeout(500);
  expect(await markerX(page)).toBeGreaterThan(resumedX);

  const time = page.locator(".header-progress .round-timer strong");
  const beforeReducedMotion = await time.innerText();
  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  await expect.poll(() => {
    return page.locator(".header-progress .round-track-progress").evaluate((element) => {
      return element.getAnimations().map((animation) => {
        return animation.playState
      });
    });
  }).toEqual(["paused"]);
  await expect(time).not.toHaveText(beforeReducedMotion);
  const reducedMotionX = await markerX(page);
  await page.waitForTimeout(250);
  expect(await markerX(page)).toBe(reducedMotionX);

  await page.emulateMedia({
    reducedMotion: "no-preference",
  });
  await expect.poll(() => {
    return page.locator(".header-progress .round-track-progress").evaluate((element) => {
      return element.getAnimations().map((animation) => {
        return animation.playState
      });
    });
  }).toEqual(["running"]);
  const motionRestoredX = await markerX(page);
  await page.waitForTimeout(500);
  expect(await markerX(page)).toBeGreaterThan(motionRestoredX);
});

test("a visibilitychange resynchronizes the marker after a wall-clock jump", async ({ page }) => {
  await page.goto("/?demo=1");
  await expect(page.locator(".header-progress .round-head")).toBeVisible();
  const before = await markerX(page);
  const track = await page.locator(".header-progress [role=progressbar]").boundingBox();
  expect(track).not.toBeNull();
  const now = await page.evaluate(() => {
    return Date.now()
  });
  await page.clock.setSystemTime(now + 10_000);
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  // Ten seconds on the demo's 120-second round should advance about 1/12 of the track.
  await expect.poll(() => {
    return markerX(page)
  }).toBeGreaterThan(before + track!.width * 9 / 120);
  expect(await markerX(page)).toBeLessThan(before + track!.width * 12 / 120);
});
