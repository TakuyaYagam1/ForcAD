import { expect, test } from "@playwright/test";
import { loginAsAdmin } from "./support";

test("demo checker overview drills down to a published snapshot without inventing checker runs", async ({ page }) => {
  await page.goto("/?demo=1");
  await loginAsAdmin(page, {
    username: "demo",
    password: "demo",
  });
  await page.getByRole("navigation", {
    name: "Разделы админки",
  }).getByRole("link", {
    name: "Сервисы",
  }).click();

  const panel = page.getByRole("region", {
    name: "Чекеры",
  });
  const teamSelect = panel.getByRole("combobox", {
    name: "Команда / сервер",
  });
  await teamSelect.selectOption({
    label: "Все команды",
  });
  await panel.getByRole("combobox", {
    name: "Сервис",
  }).selectOption({
    label: "Vault",
  });

  const northstar = panel.getByRole("row", {
    name: /Northstar/,
  });
  await northstar.getByRole("button", {
    name: /128/,
  }).click();
  await expect(teamSelect.locator("option:checked")).toContainText("Northstar");
  await expect(panel.getByRole("spinbutton", {
    name: "Раунд для просмотра",
  })).toHaveValue("128");
  await expect(panel).toContainText("Данных о запуске чекера нет.");
  await expect(panel.getByText("101 UP", {
    exact: true,
  })).toBeVisible();
});
