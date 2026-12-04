import { expect, test } from "@playwright/test";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";

test("country and service changes use ForcAD identities and refresh the board", async ({ page }) => {
  const response = await page.request.get("/api/v1/client/scoreboard/");
  expect(response.ok()).toBe(true);
  const snapshot = await response.json() as Scoreboard;
  const participant = snapshot.teams.find((team) => team.active && team.kind === "player")!;
  const firstService = snapshot.tasks[0];
  let country = "Japan";
  let serviceName = "Search queue v2";
  await page.routeWebSocket("**/api/v1/events/ws", () => {});
  await page.route("**/api/v1/client/scoreboard/", async (route) => {
    await route.fulfill({
      json: {
        ...snapshot,
        teams: [{
          ...participant,
          name: country,
          logo_path: ""
        }],
        tasks: Array.from({
          length: 7
        }, (_, index) => ({
          ...firstService,
          id: index === 0 ? firstService.id : `019bf7c0-0000-7000-8000-00000000000${index}`,
          name: index === 0 ? serviceName : `Additional service ${index}`,
        })),
      }
    });
  });
  await page.route("**/api/v1/client/status/", (route) => route.fulfill({
    json: snapshot.runtime
  }));

  await page.setViewportSize({
    width: 1024,
    height: 900
  });
  const firstFlag = page.waitForResponse("**/brand/flags/jp.svg");
  await page.goto(`/team/${participant.id}`);
  expect((await firstFlag).ok()).toBe(true);
  await expect(page.getByRole("heading", {
    name: "Japan",
    exact: true
  })).toBeVisible();
  await expect(page.locator(".services-grid .service-card")).toHaveCount(7);
  await expect(page.locator(".services-grid")).toContainText("Search queue v2");
  const widthsAndRows = await page.locator(".services-grid .service-card").evaluateAll((cards) => {
    const boxes = cards.map((card) => card.getBoundingClientRect());
    return {
      minWidth: Math.min(...boxes.map((box) => box.width)),
      rows: new Set(boxes.map((box) => box.top)).size,
    };
  });
  expect(widthsAndRows.minWidth).toBeGreaterThanOrEqual(149);
  expect(widthsAndRows.rows).toBeGreaterThan(1);

  country = "Kenya";
  serviceName = "Index pipeline";
  const nextFlag = page.waitForResponse("**/brand/flags/ke.svg");
  await page.reload();
  expect((await nextFlag).ok()).toBe(true);
  await expect(page.getByRole("heading", {
    name: "Kenya",
    exact: true
  })).toBeVisible();
  await expect(page.locator(".services-grid")).toContainText("Index pipeline");
  await expect(page.locator(".service-viz-card")).toHaveCount(7);
});


test("a live deployment ignores demo and preview parameters and stale demo storage", async ({ page }) => {
  const api = await page.request.get("/api/v1/client/scoreboard/");
  expect(api.ok()).toBe(true);
  const snapshot = await api.json() as Scoreboard;
  const realTeams = snapshot.teams.filter((team) => team.active && team.kind === "player");
  await page.addInitScript(() => sessionStorage.setItem("forcad-demo-mode", "on"));
  const scoreboard = page.waitForResponse("**/api/v1/client/scoreboard/");
  await page.goto("/?demo=1&preview=large");
  expect((await scoreboard).ok()).toBe(true);
  await expect(page.locator(".scoreboard-table tbody tr")).toHaveCount(realTeams.length);
  for (const team of realTeams) {
    await expect(page.locator(`[data-team-id="${team.id}"] .team-name`)).toHaveText(team.name);
  }
});
