import { expect, test } from "@playwright/test";
import { createE2EContext, loginAsAdmin, readAdminCredentials } from "./support";

const teamId = "0199f7c0-0000-7000-8000-000000000051";
const taskId = "0199f7c0-0000-7000-8000-000000000052";

test("team creation and edits show distinct confirmation after navigation", async ({ browser }) => {
  const context = await createE2EContext(browser);
  const page = await context.newPage();
  let team: Record<string, unknown> | null = null;

  try {
    await loginAsAdmin(page, await readAdminCredentials());
    await page.route("**/api/v1/admin/teams/", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }

      expect(route.request().postDataJSON()).not.toHaveProperty("version");
      team = {
        ...route.request().postDataJSON(),
        id: teamId,
        token: "0123456789abcdef",
        version: "team-v1",
      };
      await route.fulfill({
        json: team
      });
    });
    let teamRevision = 1;
    let teamConflict = true;
    await page.route(`**/api/v1/admin/teams/${teamId}/`, async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        expect(body.version).toBe(team?.version);
        if (teamConflict) {
          teamConflict = false;
          await route.fulfill({
            status: 409,
            json: {
              error: "Team constraint conflict"
            },
          });
          return;
        }

        team = {
          ...team,
          ...body,
          id: teamId,
          version: `team-v${++teamRevision}`,
        };
      }

      await route.fulfill({
        json: team
      });
    });
    await page.goto("/admin/team/create");
    await page.getByLabel("Название команды", {
      exact: true
    }).fill("Team test");
    await page.getByLabel("IP-адрес", {
      exact: true
    }).fill("192.0.2.51");
    await page.getByRole("button", {
      name: "Сохранить"
    }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/team/${teamId}$`));
    await expect(page.getByTestId("admin-notification")).toContainText("Команда добавлена");
    for (const width of [1568, 720]) {
      await page.setViewportSize({
        width,
        height: 900
      });
      await expect.poll(async () => {
        const header = await page.locator(".site-header").boundingBox();
        const notification = await page.getByTestId("admin-notification").boundingBox();
        return header !== null
          && notification !== null
          && notification.y >= header.y + header.height + 8;
      }).toBe(true);
    }
    await page.setViewportSize({
      width: 1280,
      height: 720
    });

    const teamName = page.getByLabel("Название команды", {
      exact: true
    });
    const saveButton = page.getByRole("button", {
      name: "Сохранить",
      exact: true
    });
    await teamName.fill("Team test edited");
    await saveButton.click();
    await expect(page.getByRole("alert")).toContainText("Team constraint conflict");
    await expect(saveButton).toBeEnabled();
    await expect(teamName).toHaveValue("Team test edited");
    await teamName.fill("Team test corrected");
    await saveButton.click();
    await expect(page.getByTestId("admin-notification")).toContainText("Команда сохранена");
    await page.getByLabel("Активна").uncheck();
    await page.getByRole("button", {
      name: "Сохранить"
    }).click();
    await expect(page.getByTestId("admin-notification")).toContainText("Команда отключена");
  } finally {
    await context.close();
  }
});

test("service creation and edits show distinct confirmation after navigation", async ({ browser }) => {
  const context = await createE2EContext(browser);
  const page = await context.newPage();
  let task: Record<string, unknown> = {};

  try {
    await loginAsAdmin(page, await readAdminCredentials());
    await page.route("**/api/v1/admin/tasks/", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }

      expect(route.request().postDataJSON()).not.toHaveProperty("version");
      task = {
        ...route.request().postDataJSON(),
        id: taskId,
        version: "task-v1",
      };
      await route.fulfill({
        json: task
      });
    });
    let taskRevision = 1;
    let taskConflict = true;
    await page.route(`**/api/v1/admin/tasks/${taskId}/`, async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        expect(body.version).toBe(task.version);
        if (taskConflict) {
          taskConflict = false;
          await route.fulfill({
            status: 409,
            json: {
              error: "Task constraint conflict"
            },
          });
          return;
        }

        task = {
          ...task,
          ...body,
          id: taskId,
          version: `task-v${++taskRevision}`,
        };
      }

      await route.fulfill({
        json: task
      });
    });
    await page.goto("/admin/task/create");
    const checkerType = page.getByRole("combobox", {
      name: "Тип чекера",
    });
    await expect(checkerType).toHaveValue("hackerdom");
    await checkerType.selectOption("pfr");
    await page.getByLabel("Название сервиса", {
      exact: true
    }).fill("Service test");
    await page.getByLabel("Путь к чекеру", {
      exact: true
    }).fill("example/checker.py");
    await page.getByRole("button", {
      name: "Сохранить"
    }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/task/${taskId}$`));
    await expect(page.getByTestId("admin-notification")).toContainText("Сервис добавлен");
    await expect(checkerType).toHaveValue("pfr");

    // Imported games can use the worker's underscore-separated tags.
    task.checker_type = "hackerdom_nfr";
    await page.reload();
    await expect(checkerType).toHaveValue("hackerdom_nfr");

    const taskName = page.getByLabel("Название сервиса", {
      exact: true
    });
    const saveButton = page.getByRole("button", {
      name: "Сохранить",
      exact: true
    });
    await taskName.fill("Service test edited");
    await saveButton.click();
    await expect(page.getByRole("alert")).toContainText("Task constraint conflict");
    await expect(saveButton).toBeEnabled();
    await expect(taskName).toHaveValue("Service test edited");
    await taskName.fill("Service test corrected");
    await saveButton.click();
    await expect(page.getByTestId("admin-notification")).toContainText("Сервис сохранён");
    await page.reload();
    await expect(checkerType).toHaveValue("hackerdom_nfr");
    await checkerType.selectOption("nfr");
    await page.getByLabel("Сервис активен").uncheck();
    await page.getByRole("button", {
      name: "Сохранить"
    }).click();
    await expect(page.getByTestId("admin-notification")).toContainText("Сервис отключён");
  } finally {
    await context.close();
  }
});
