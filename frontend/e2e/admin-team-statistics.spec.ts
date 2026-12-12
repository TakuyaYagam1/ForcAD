import { expect, test } from "@playwright/test";

test.use({
  storageState: {
    cookies: [],
    origins: [],
  },
});

test("team statistics keep the team filter across tabs and use the full panel height", async ({ page }) => {
  await page.setViewportSize({
    width: 1568,
    height: 890,
  });
  await page.goto("/admin/login?demo=1");
  await page.getByLabel("Username", {
    exact: true
  }).fill("demo");
  await page.getByLabel("Password", {
    exact: true
  }).fill("demo");
  await page.getByRole("button", {
    name: "Sign in",
    exact: true
  }).click();
  await page.getByRole("button", {
    name: /United Arab Emirates, Vault/,
  }).click();
  const dialog = page.getByRole("dialog", {
    name: "Vault",
    exact: true,
  });
  await expect(dialog.locator(".service-dialog-team")).toHaveText("United Arab Emirates");
  const gameHistory = dialog.getByRole("table", {
    name: "Checker history",
  });
  await expect(gameHistory.getByRole("row").nth(1)).toBeVisible();
  await expect(gameHistory.getByRole("columnheader", {
    name: "+FLAGS",
  })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", {
    name: "New event",
    exact: true
  }).click();
  await page.getByRole("navigation", {
    name: "Admin sections"
  }).getByRole("link", {
    name: "Teams",
    exact: true
  }).click();

  const statistics = page.getByRole("tab", {
    name: "Statistics",
    exact: true
  });
  const team = page.getByRole("combobox", {
    name: "Team",
    exact: true
  });
  const metrics = page.getByRole("table", {
    name: "Team and service statistics"
  });
  await expect(statistics).toHaveAttribute("aria-selected", "true");
  await expect(team).toHaveValue("");
  await expect(metrics.getByRole("row", {
    name: /United Arab Emirates.*Vault.*%/
  })).toBeVisible();
  await expect(metrics.getByRole("row", {
    name: /Saudi Arabia.*Vault.*%/
  })).toBeVisible();

  await page.getByRole("tab", {
    name: "Events",
    exact: true
  }).click();
  const events = page.getByRole("region", {
    name: "Recent events"
  }).getByRole("listitem");
  const emirates = page.getByRole("link", {
    name: "United Arab Emirates",
    exact: true
  });
  await expect(events.filter({
    has: emirates
  }).first()).toBeVisible();
  await expect(events.filter({
    hasNot: emirates
  }).first()).toBeVisible();
  await team.selectOption({
    label: "United Arab Emirates"
  });
  await expect(events.filter({
    has: emirates
  }).first()).toBeVisible();
  await expect(events.filter({
    hasNot: emirates
  })).toHaveCount(0);

  await statistics.click();
  await expect(metrics.getByRole("row", {
    name: /Saudi Arabia/
  })).toHaveCount(0);
  const history = page.getByRole("region", {
    name: "Completed rounds"
  });
  await expect(history.getByRole("row").nth(1)).toBeVisible();
  const panel = page.getByRole("region", {
    name: "Statistics",
    exact: true
  });
  const panelBox = await panel.boundingBox();
  const teamsBox = await page.locator(".admin-entity-list").boundingBox();
  expect(panelBox && teamsBox && Math.abs(panelBox.height - teamsBox.height)).toBeLessThan(2);
  const oldest = Number(await history.getByRole("rowheader").last().innerText());
  expect(oldest).toBeGreaterThan(1);
  const olderRounds = history.getByRole("button", {
    name: "Load older rounds",
  });
  await olderRounds.scrollIntoViewIfNeeded();
  await expect(history.getByRole("rowheader", {
    name: String(oldest - 1),
    exact: true,
  })).toBeAttached();
  await olderRounds.scrollIntoViewIfNeeded();
  await expect(history.getByRole("rowheader").last()).toHaveText("1");

  await page.getByRole("combobox", {
    name: "Service",
    exact: true
  }).selectOption({
    label: "Vault"
  });
  await expect(panel.getByRole("table", {
    name: "Checker history"
  })).toBeVisible();
});
