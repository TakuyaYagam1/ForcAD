import { expect, test, type Page } from "@playwright/test";
import type { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod";
import { readAdminCredentials } from "./support";

async function signIn(page: Page) {
  const credentials = await readAdminCredentials();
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
}

test("the isolated ForcAD admin persists country and service renames without changing their IDs", async ({ page }) => {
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

  await signIn(page);

  const save = async (kind: "team" | "task", id: string) => {
    const saved = page.waitForResponse((response) => {
      return new URL(response.url()).pathname === `/api/v1/admin/${kind}s/${id}/` &&
        response.request().method() === "PUT";
    });
    await page.getByRole("button", {
      name: "Save",
      exact: true
    }).click();
    expect((await saved).status(), `Save ${kind} in the fixture`).toBe(200);
  };

  const country = page.getByLabel("Country", {
    exact: true
  });
  const override = page.getByLabel("Flag image override (optional)");
  const editTeam = () => page.goto(`/admin/team/${team.id}`);
  const renameTask = async (name: string) => {
    await page.goto(`/admin/task/${service.id}`);
    await page.getByLabel("Service name", {
      exact: true
    }).fill(name);
    await save("task", service.id);
  };
  const expectFlag = async (container: ReturnType<Page["locator"]>, code: string) => {
    const image = container.locator(".team-avatar--flag img");
    await expect(image).toHaveAttribute("src", new RegExp(`/brand/flags/${code}\\.svg$`));
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  };

  try {
    await editTeam();
    await country.fill("Kenya");
    const preview = page.locator(".logo-preview");
    await expectFlag(preview, "ke");
    await override.fill("/brand/flags/np.svg");
    await expectFlag(preview, "np");
    await save("team", team.id);

    await page.goto("/admin/teams");
    await expectFlag(page.getByRole("link", {
      name: "Kenya",
      exact: true
    }), "np");
    await page.goto("/admin/scoreboard");
    const row = page.locator(`[data-team-id="${team.id}"]`);
    await expectFlag(row, "np");
    for (const width of [1280, 390]) {
      await page.setViewportSize({
        width,
        height: 900
      });
      const flagBox = (await row.locator(".team-avatar--flag").boundingBox())!;
      expect(flagBox.width).toBeGreaterThanOrEqual(32);
      expect(flagBox.width / flagBox.height).toBeCloseTo(1.5, 1);
    }

    await editTeam();
    await expect(override).toHaveValue("/brand/flags/np.svg");
    await page.getByRole("button", {
      name: "Use country flag"
    }).press("Enter");
    await expect(override).toBeFocused();
    await expect(override).toHaveValue("");
    await expectFlag(preview, "ke");
    await save("team", team.id);
    await renameTask("Review search queue");
    await expect.poll(async () => {
      const current = await board();
      const updatedTeam = current.teams.find((item) => item.id === team.id);
      return [updatedTeam?.name, updatedTeam?.logo_path, current.tasks.find((item) => item.id === service.id)?.name];
    }).toEqual(["Kenya", "", "Review search queue"]);

    const flag = page.waitForResponse("**/brand/flags/ke.svg");
    await page.goto(`/team/${team.id}`);
    expect((await flag).ok()).toBe(true);
    await expect(page.getByRole("heading", {
      name: "Kenya",
      exact: true
    })).toBeVisible();
    await expect(page.locator(".services-grid")).toContainText("Review search queue");
  } finally {
    await editTeam();
    await country.fill(team.name);
    await override.fill(team.logo_path);
    await save("team", team.id);
    await renameTask(service.name);
    await expect.poll(async () => {
      const current = await board();
      return [
        current.teams.find((item) => item.id === team.id)?.name,
        current.tasks.find((item) => item.id === service.id)?.name,
      ];
    }).toEqual([team.name, service.name]);
  }
});


test("admin groups share a desktop row and the match controls stay above the roster on mobile", async ({ page }) => {
  await page.setViewportSize({
    width: 1568,
    height: 900
  });
  await signIn(page);
  const headings = ["Match controls", "Teams and services", "Settings and announcements"];
  const groups = headings.map((name) => page.getByRole("heading", {
    name,
    exact: true
  }));
  const bounds = async () => Promise.all(groups.map(async (heading) => {
    await expect(heading).toBeInViewport({
      ratio: 1
    });
    return (await heading.boundingBox())!;
  }));
  const [match, roster, settings] = await bounds();
  expect(match.y).toBeCloseTo(roster.y, 0);
  expect(roster.y).toBeCloseTo(settings.y, 0);
  expect(match.x + match.width).toBeLessThan(roster.x);
  expect(roster.x + roster.width).toBeLessThan(settings.x);

  await page.setViewportSize({
    width: 390,
    height: 900
  });
  const [smallMatch, smallRoster, smallSettings] = await bounds();
  expect(smallMatch.y + smallMatch.height).toBeLessThan(smallRoster.y);
  expect(smallRoster.y + smallRoster.height).toBeLessThan(smallSettings.y);
  for (const name of ["Add team", "Add service", "Publish announcement", "Game settings"]) {
    await expect(page.getByRole("button", {
      name,
      exact: true
    })).toBeInViewport({
      ratio: 1
    });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("admin keeps the round timer in the header and opens game settings", async ({ page }) => {
  await page.setViewportSize({
    width: 1536,
    height: 880
  });
  await signIn(page);
  const header = page.locator(".site-header");
  const progress = header.getByRole("progressbar");
  await expect(progress).toBeVisible();
  const [brandBox, progressBox, headerBox] = await Promise.all([
    header.locator(".brand-lockup").boundingBox(),
    progress.boundingBox(),
    header.boundingBox(),
  ]);
  expect(progressBox!.x).toBeGreaterThan(brandBox!.x + brandBox!.width);
  expect(progressBox!.y + progressBox!.height).toBeLessThanOrEqual(headerBox!.y + headerBox!.height);
  expect(progressBox!.width).toBeLessThanOrEqual(320);
  expect(progressBox!.width).toBeGreaterThanOrEqual(120);
  await expect(header.locator(".header-progress")).not.toContainText(/\d+%/);

  const settings = page.getByRole("button", {
    name: "Game settings",
    exact: true
  });
  await settings.click();
  await expect(page.getByRole("dialog", {
    name: "Game settings"
  })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
});


test("canceling a match confirmation returns keyboard focus to the match control", async ({ page }) => {
  await signIn(page);
  const start = page.getByRole("button", {
    name: "Start practice game",
    exact: true
  });
  await start.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Start practice game?",
    exact: true
  });
  await expect(dialog.getByRole("button", {
    name: "Cancel",
    exact: true
  })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(start).toBeFocused();
});
