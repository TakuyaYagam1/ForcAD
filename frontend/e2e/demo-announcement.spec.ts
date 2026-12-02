import { expect, test } from "@playwright/test";
import { loginAsAdmin } from "./support";

test("an organizer announcement published in the demo appears in public Events", async ({ page }) => {
  await page.goto("/?demo=1");
  await loginAsAdmin(page, {
    username: "demo",
    password: "demo",
  });

  await page.getByRole("button", {
    name: "Опубликовать объявление",
  }).click();
  const dialog = page.getByRole("dialog");
  const title = "Расписание финала";
  const body = "Следующий раунд начнётся в 16:00 UTC.";
  await dialog.getByLabel("Заголовок объявления").fill(title);
  await dialog.getByLabel("Текст объявления").fill(body);
  await dialog.getByRole("button", {
    name: "Опубликовать объявление",
  }).click();
  await expect(page.getByText("Объявление опубликовано.", {
    exact: true,
  })).toBeVisible();

  await page.keyboard.press("Escape");
  await page.locator(".header-brand a[href='/']").click();
  await page.getByRole("link", {
    name: "События",
    exact: true,
  }).click();
  const event = page.getByRole("listitem").filter({
    hasText: title
  });
  await expect(event).toHaveCount(1);
  await expect(event).toContainText(body);
});
