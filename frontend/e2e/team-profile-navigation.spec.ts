import { expect, test } from "@playwright/test";

test("reopening a team profile resets scroll and the service carousel", async ({ page }) => {
  await page.setViewportSize({
    width: 1440,
    height: 900,
  });
  await page.emulateMedia({
    reducedMotion: "reduce"
  });
  await page.goto("/teams");
  const lastTeam = page.locator(".team-card").last();
  await expect(lastTeam).toBeVisible();
  const teamPath = await lastTeam.getAttribute("href");
  const teamLink = page.locator(`.team-card[href="${teamPath}"]`);
  const stage = page.locator(".service-viz-stage");
  const fullscreen = page.locator(".service-viz-fullscreen");

  const expectProfileStart = async () => {
    await expect(page.locator(".team-header h1")).toBeInViewport();
    await expect(stage).toHaveAttribute("data-expanded", "false");
    await expect(fullscreen).toHaveCount(0);
    await expect(stage.locator(".service-viz-card").first()).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  };
  const scrollToServices = async () => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(stage).toHaveAttribute("data-expanded", "true");
  };

  await teamLink.click();
  await expectProfileStart();
  await scrollToServices();
  const next = stage.locator(".service-viz-nav--next");
  if (await next.count()) {
    await next.click();
  }

  await stage.locator(".service-viz-card.is-front").press("Enter");
  await expect(fullscreen).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  await page.goBack();
  await expect(teamLink).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");

  await teamLink.click();
  await expectProfileStart();
  await scrollToServices();
  await page.goBack();
  await expect(teamLink).toBeVisible();
  await page.goForward();
  await expectProfileStart();
});
