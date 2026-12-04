import { expect, test } from "@playwright/test";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";
import { readAdminCredentials } from "./support";

test("the isolated ForcAD admin persists country and service renames without changing their IDs", async ({ page }) => {
  const credentials = await readAdminCredentials();
  const board = async (): Promise<Scoreboard> => {
    const response = await page.request.get("/api/v1/client/scoreboard/");
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const snapshot = await board();
  const team = snapshot.teams.find((item) => item.name === "first");
  const service = snapshot.tasks.find((item) => item.name === "example");
  if (!team || !service) {
    throw new Error("This test requires the dedicated first/example deployment fixture.");
  }

  await page.goto("/admin/login");
  await page.getByLabel("Username", {
    exact: true
  }).fill(credentials.username);
  await page.getByLabel("Password", {
    exact: true
  }).fill(credentials.password);
  await page.getByRole("button", {
    name: "Sign in",
    exact: true
  }).click();
  await expect(page).toHaveURL(/\/admin\/scoreboard\/?$/);

  const rename = async (kind: "team" | "task", id: string, label: string, value: string) => {
    await page.goto(`/admin/${kind}/${id}`);
    await page.getByLabel(label, {
      exact: true
    }).fill(value);
    const saved = page.waitForResponse((response) => {
      return new URL(response.url()).pathname === `/api/v1/admin/${kind}s/${id}/` &&
        response.request().method() === "PUT";
    });
    await page.getByRole("button", {
      name: "Save",
      exact: true
    }).click();
    expect((await saved).ok()).toBe(true);
  };

  try {
    await rename("team", team.id, "Country", "Kenya");
    await rename("task", service.id, "Service name", "Review search queue");
    await expect.poll(async () => {
      const current = await board();
      return [
        current.teams.find((item) => item.id === team.id)?.name,
        current.tasks.find((item) => item.id === service.id)?.name,
      ];
    }).toEqual(["Kenya", "Review search queue"]);

    const flag = page.waitForResponse("**/brand/flags/ke.svg");
    await page.goto(`/team/${team.id}`);
    expect((await flag).ok()).toBe(true);
    await expect(page.getByRole("heading", {
      name: "Kenya",
      exact: true
    })).toBeVisible();
    await expect(page.locator(".services-grid")).toContainText("Review search queue");
  } finally {
    await rename("team", team.id, "Country", team.name);
    await rename("task", service.id, "Service name", service.name);
    await expect.poll(async () => {
      const current = await board();
      return [
        current.teams.find((item) => item.id === team.id)?.name,
        current.tasks.find((item) => item.id === service.id)?.name,
      ];
    }).toEqual([team.name, service.name]);
  }
});
