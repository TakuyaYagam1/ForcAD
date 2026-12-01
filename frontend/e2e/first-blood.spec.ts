import { expect, test } from "@playwright/test";

test("first blood stays pinned and marks the winning service", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });

  await page.setViewportSize({
    width: 1568,
    height: 980,
  });
  await page.goto("/live?demo=1");
  const pinned = page.getByRole("region", {
    name: "First Blood",
  });
  const capture = pinned.locator(".event-item").filter({
    hasText: "Blue Circuit",
  }).filter({
    hasText: "Byteforge",
  }).filter({
    hasText: "Vault",
  });
  await expect(capture).toHaveCount(1);

  const recent = page.getByRole("region", {
    name: "Recent competition events",
  });
  await expect(recent).toBeVisible();
  await expect(recent.locator(".event-item").filter({
    hasText: "Blue Circuit",
  }).filter({
    hasText: "Byteforge",
  }).filter({
    hasText: "Vault",
  })).toHaveCount(0);

  await page.getByRole("searchbox", {
    name: "Find events by team or service",
  }).fill("Vault");
  await expect(pinned.locator(".event-item")).toHaveCount(1);
  await expect(capture).toHaveCount(1);

  await page.goto("/?demo=1");
  const winningService = page.locator(
    '[data-team-id="0199f7c0-0000-7000-8000-000000000004"] .service-column',
  ).first().locator(".service-cell");
  const marker = winningService.locator(".service-first-blood");
  await expect(marker).toBeVisible();
  await expect(winningService).toHaveAttribute("aria-label", /First Blood/);
  const plainService = page.getByRole("button", {
    name: /Byteforge · Vault/,
  });
  await expect(plainService).not.toHaveAttribute("aria-label", /First Blood/);
  const metricsInset = async (target: typeof winningService) => {
    return target.evaluate((button) => {
      const lastMetric = button.querySelector(".service-metric:last-child")!;
      return button.getBoundingClientRect().right - lastMetric.getBoundingClientRect().right;
    });
  };
  for (const width of [1568, 2560]) {
    await page.setViewportSize({
      width,
      height: 980,
    });
    const cell = (await winningService.boundingBox())!;
    const drop = (await marker.boundingBox())!;
    expect(drop.width).toBeGreaterThanOrEqual(16);
    expect(drop.y - cell.y).toBeLessThan(8);
    if (width === 2560) {
      expect(cell.x + cell.width - drop.x - drop.width).toBeLessThan(8);
    }

    expect(Math.abs(await metricsInset(winningService) - await metricsInset(plainService))).toBeLessThan(1);
    const overlapsMetric = await marker.evaluate((badge) => {
      const drop = badge.getBoundingClientRect();
      return [...badge.parentElement!.querySelectorAll(".service-metric > *")].some((metric) => {
        const bounds = metric.getBoundingClientRect();
        return drop.left < bounds.right && drop.right > bounds.left &&
          drop.top < bounds.bottom && drop.bottom > bounds.top;
      });
    });
    expect(overlapsMetric).toBe(false);
  }
});

test("credit stays above the bottom edge of a scrollable page", async ({ page }) => {
  await page.setViewportSize({
    width: 390,
    height: 680,
  });
  await page.goto("/live?demo=1");
  const footer = page.getByRole("contentinfo");
  await expect(footer).toHaveText("Powered by o1d_bu7_go1d");
  const viewport = page.viewportSize()!;
  const atBottom = async () => {
    const bounds = (await footer.boundingBox())!;
    return Math.abs(bounds.y + bounds.height - viewport.height);
  };
  await expect.poll(atBottom).toBeLessThan(2);
  await page.keyboard.press("End");
  await expect.poll(() => {
    return page.evaluate(() => {
      return window.scrollY;
    });
  }).toBeGreaterThan(0);
  await expect.poll(atBottom).toBeLessThan(2);
});
