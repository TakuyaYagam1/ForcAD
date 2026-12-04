import { expect, test, type Page } from "@playwright/test";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";
import { expectDocumentSecurity, observeCSP } from "./support";

function waitForScoreboard(page: Page) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/v1/client/scoreboard/" && response.request().method() === "GET";
  });
}

test("public team list, direct profile reload, service visualizations, and scoreboard load", async ({ page }) => {
  const cspViolations = await observeCSP(page);

  const scoreboardResponse = waitForScoreboard(page);
  expectDocumentSecurity(await page.goto("/teams"));
  const response = await scoreboardResponse;
  expect(response.status()).toBe(200);
  const scoreboard = await response.json() as Scoreboard;
  const participants = scoreboard.teams.filter((team) => team.active && team.kind === "player");
  expect(participants.length).toBeGreaterThan(0);

  await expect(page.getByRole("region", {
    name: "Top teams",
  })).toBeVisible();
  await expect(page.locator('a[href^="/team/"]')).toHaveCount(participants.length);

  const participant = participants[0];
  const profilePath = `/team/${participant.id}`;
  const teamLink = page.locator(`a[href="${profilePath}"]`);
  await expect(teamLink).toContainText(participant.name);
  await teamLink.click();
  await expect(page).toHaveURL(new RegExp(`${profilePath}$`));

  const profileHeading = page.getByRole("heading", {
    name: participant.name,
    exact: true,
  });
  await expect(profileHeading).toBeVisible();

  const reloadedScoreboard = waitForScoreboard(page);
  expectDocumentSecurity(await page.reload());
  expect((await reloadedScoreboard).status()).toBe(200);
  await expect(profileHeading).toBeVisible();
  await expect(page.getByRole("heading", {
    name: "Service status",
    exact: true,
  })).toBeVisible();

  const visualizations = page.getByRole("region", {
    name: "Service visualizations",
  });
  await expect(visualizations).toBeVisible();
  await expect(visualizations.locator(".service-viz-card")).toHaveCount(scoreboard.tasks.length);

  const rootScoreboard = waitForScoreboard(page);
  expectDocumentSecurity(await page.goto("/"));
  expect((await rootScoreboard).status()).toBe(200);
  await expect(page.getByRole("heading", {
    name: "Team standings",
    exact: true,
  })).toBeVisible();
  expect(cspViolations).toEqual([]);
});
