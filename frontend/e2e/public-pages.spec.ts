import { expect, test } from "@playwright/test";
import {
  createE2EContext,
  expectDocumentSecurity,
  loginAsAdmin,
  observeCSP,
  readAdminCredentials,
  resetPractice,
} from "./support";

test("public team list, direct profile reload, history, and scoreboard load", async ({ browser, page }) => {
  const cspViolations = await observeCSP(page);
  const adminContext = await createE2EContext(browser);
  const admin = await adminContext.newPage();
  let authenticated = false;

  try {
    const scoreboardResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/client/scoreboard/" && response.request().method() === "GET";
    });
    expectDocumentSecurity(await page.goto("/teams"));
    expect((await scoreboardResponse).status()).toBe(200);
    await expect(page.getByRole("region", {
      name: "Топ команд"
    })).toBeVisible();

    const teamLinks = page.locator('a[href^="/team/"]');
    await expect(teamLinks).toHaveCount(2);
    const firstTeam = teamLinks.filter({
      hasText: "first"
    });
    const secondTeam = teamLinks.filter({
      hasText: "second"
    });
    await expect(firstTeam).toHaveCount(1);
    await expect(secondTeam).toHaveCount(1);
    const href = await firstTeam.getAttribute("href");
    const teamId = /^\/team\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(href ?? "")?.[1];
    expect(teamId).toBeDefined();

    await page.goto(`/team/${teamId}`);
    await expect(page.getByRole("heading", {
      name: "first",
      exact: true
    })).toBeVisible();
    await expect(page.getByRole("heading", {
      name: "История раундов",
      exact: true
    })).toBeVisible();
    await expect(page.getByRole("region", {
      name: "История раундов команды"
    })).toBeVisible();
    const history = page.getByRole("table", {
      name: "История результатов команды по раундам"
    });
    await expect(history).toBeVisible();
    await expect(history).toContainText("История раундов пока недоступна.");

    // The waiting board has no published round to request history for.
    await loginAsAdmin(admin, await readAdminCredentials());
    authenticated = true;
    const start = {
      name: "Начать тестовую игру",
      exact: true,
    };
    await admin.getByRole("button", start).click();
    const waitForHistory = () => page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === `/api/v1/client/teams/${teamId}/` &&
        response.request().method() === "GET" && Number(url.searchParams.get("through_round")) > 0;
    }, {
      timeout: 90_000,
    });
    const [historyResponse] = await Promise.all([
      waitForHistory(),
      admin.getByRole("dialog").getByRole("button", start).click(),
    ]);
    expect(historyResponse.status()).toBe(200);

    const directReloadHistory = waitForHistory();
    await page.reload();
    expect((await directReloadHistory).status()).toBe(200);
    await expect(page.getByRole("heading", {
      name: "first",
      exact: true
    })).toBeVisible();

    const rootScoreboard = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/client/scoreboard/" && response.request().method() === "GET";
    });
    await page.goto("/");
    expect((await rootScoreboard).status()).toBe(200);
    await expect(page.getByRole("heading", {
      name: "Рейтинг команд",
      exact: true
    })).toBeVisible();
    expect(cspViolations).toEqual([]);
  } finally {
    try {
      if (authenticated) {
        await resetPractice(admin);
      }
    } finally {
      await adminContext.close();
    }
  }
});
