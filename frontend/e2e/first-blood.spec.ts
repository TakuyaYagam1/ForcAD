import { expect, test } from "@playwright/test";

test("demo pins one first blood for each service", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });

  await page.setViewportSize({
    width: 1568,
    height: 980,
  });
  await page.goto("/live?demo=1");
  const recent = page.getByRole("region", {
    name: "Recent competition events",
  });
  await expect(recent).toBeVisible();
  await expect(recent.locator(".event-item").filter({
    hasText: "Bahrain",
  }).filter({
    hasText: "Saudi Arabia",
  }).filter({
    hasText: "Vault",
  })).toHaveCount(1);
  await expect(recent.locator(".event-item").filter({
    hasText: "Russia",
  }).filter({
    hasText: "Germany",
  }).filter({
    hasText: "Mail",
  })).toHaveCount(1);

  await expect(recent.locator(".event-first-blood-icon")).toHaveCount(5);
  const filter = page.getByRole("button", {
    name: "First Blood only 5",
  });
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(recent).toHaveCount(0);
  const pinned = page.getByRole("region", {
    name: "First Blood",
  });
  await expect(pinned.locator(".event-item")).toHaveCount(5);
  for (const service of ["Vault", "Market", "Notes", "Cloud", "Mail"]) {
    await expect(pinned.locator(".event-item").filter({
      hasText: service,
    })).toHaveCount(1);
  }
  const capture = pinned.locator(".event-item").filter({
    hasText: "Bahrain",
  }).filter({
    hasText: "Saudi Arabia",
  }).filter({
    hasText: "Vault",
  });
  await expect(capture).toHaveCount(1);
  const mailCapture = pinned.locator(".event-item").filter({
    hasText: "Russia",
  }).filter({
    hasText: "Germany",
  }).filter({
    hasText: "Mail",
  });
  await expect(mailCapture).toHaveCount(1);

  const marketCapture = pinned.locator(".event-item").filter({
    hasText: "Qatar",
  }).filter({
    hasText: "Market",
  });
  await expect(marketCapture).toContainText(/credited in round 127/i);
  await expect(marketCapture).not.toContainText(/credited in round 128/i);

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
    name: /Saudi Arabia, Vault/,
  });
  const mailWinningService = page.locator(
    '[data-team-id="0199f7c0-0000-7000-8000-000000000007"] .service-column',
  ).nth(4).locator(".service-cell");
  await expect(mailWinningService.locator(".service-first-blood")).toBeVisible();
  await expect(mailWinningService).toHaveAttribute("aria-label", /First Blood/);
  for (const service of ["Vault", "Market", "Notes", "Cloud", "Mail"]) {
    const serviceCells = page.locator(".scoreboard-row .service-column").filter({
      hasText: service,
    });
    await expect(serviceCells.locator(".service-first-blood")).toHaveCount(1);
  }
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

