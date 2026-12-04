import { expect, test } from "@playwright/test";

test.use({
  storageState: {
    cookies: [],
    origins: [],
  },
});

test("the English team list works on first load and ignores a saved legacy locale", async ({ page }) => {
  await page.setViewportSize({
    width: 390,
    height: 844,
  });
  await page.goto("/teams");

  const leaders = page.getByRole("region", {
    name: "Top teams",
  });
  await expect(leaders).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("navigation", {
    name: "Main navigation",
  })).toBeInViewport();
  expect(await page.evaluate(() => {
    return document.documentElement.scrollWidth <= window.innerWidth;
  })).toBe(true);

  await page.evaluate(() => {
    localStorage.setItem("forcad-language", "ru");
  });
  await page.reload();
  await expect(leaders).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("the admin sign-in form validates missing credentials in English", async ({ page }) => {
  await page.goto("/admin/login");
  await expect(page.getByRole("heading", {
    name: "Admin sign in",
    exact: true,
  })).toBeVisible();
  await page.getByRole("button", {
    name: "Sign in",
    exact: true,
  }).click();
  await expect(page.getByText("Enter a username", {
    exact: true,
  })).toBeVisible();
  await expect(page.getByText("Enter a password", {
    exact: true,
  })).toBeVisible();
});
