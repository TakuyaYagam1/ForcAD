import { expect, test } from "@playwright/test";
import { loginAsAdmin } from "./support";

test("an organizer announcement published in the demo appears in public Events", async ({ page }) => {
  await page.goto("/?demo=1");
  await loginAsAdmin(page, {
    username: "demo",
    password: "demo",
  });

  await page.getByRole("button", {
    name: "Publish announcement",
  }).click();
  const dialog = page.getByRole("dialog");
  const title = "Расписание финала";
  const body = "Следующий раунд начнётся в 16:00 UTC.";
  await dialog.getByLabel("Announcement title").fill(title);
  await dialog.getByLabel("Announcement text").fill(body);
  await dialog.getByRole("button", {
    name: "Publish announcement",
  }).click();
  await expect(page.getByText("Announcement published.", {
    exact: true,
  })).toBeVisible();

  await page.keyboard.press("Escape");
  await page.locator(".header-brand a[href='/']").click();
  await page.getByRole("link", {
    name: "Events",
    exact: true,
  }).click();
  const event = page.getByRole("listitem").filter({
    hasText: title
  });
  await expect(event).toHaveCount(1);
  await expect(event).toContainText(body);
});
