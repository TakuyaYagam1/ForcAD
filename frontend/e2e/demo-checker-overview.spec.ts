import { expect, test } from "@playwright/test";
import { loginAsAdmin } from "./support";

test("demo checker overview drills down to a published snapshot without inventing checker runs", async ({ page }) => {
  await page.goto("/?demo=1");
  await loginAsAdmin(page, {
    username: "demo",
    password: "demo",
  });
  await page.getByRole("navigation", {
    name: "Admin sections",
  }).getByRole("link", {
    name: "Services",
  }).click();

  const panel = page.getByRole("region", {
    name: "Checkers",
  });
  const teamSelect = panel.getByRole("combobox", {
    name: "Team / server",
  });
  await teamSelect.selectOption({
    label: "All teams",
  });
  await panel.getByRole("combobox", {
    name: "Service",
  }).selectOption({
    label: "Vault",
  });

  const emirates = panel.getByRole("row", {
    name: /United Arab Emirates/,
  });
  await emirates.getByRole("button", {
    name: /128/,
  }).click();
  await expect(teamSelect.locator("option:checked")).toContainText("United Arab Emirates");
  await expect(panel.getByRole("spinbutton", {
    name: "Round to inspect",
  })).toHaveValue("128");
  await expect(panel).toContainText("Published round status only. No checker execution data is available.");
  await expect(panel.getByText("101 UP", {
    exact: true,
  })).toBeVisible();
});
