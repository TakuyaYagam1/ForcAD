import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { createE2EContext, loginAsAdmin, readAdminCredentials } from "./support";

function uniqueSuffix() {
  return `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

function entityId(page: {
  url(): string
}, kind: "team" | "task") {
  const match = new RegExp(`/admin/${kind}/([^/]+)$`).exec(new URL(page.url()).pathname);
  if (!match) {
    throw new Error(`Could not read the ${kind} ID from the editor URL`);
  }

  return match[1];
}

async function setTaskCheckerType(page: Page, id: string, checkerType: string) {
  const result = await page.evaluate(async ({ id, checkerType }) => {
    const sessionResponse = await fetch("/api/v1/admin/status/");
    if (!sessionResponse.ok) {
      return {
        status: sessionResponse.status
      };
    }

    const session = await sessionResponse.json() as {
      csrf_token?: unknown
    };
    if (typeof session.csrf_token !== "string") {
      return {
        status: 500
      };
    }

    const taskResponse = await fetch(`/api/v1/admin/tasks/${id}/`);
    if (!taskResponse.ok) {
      return {
        status: taskResponse.status
      };
    }

    const task = await taskResponse.json() as Record<string, unknown>;
    const version = task.version;
    if (typeof version !== "string") {
      return {
        status: 500
      };
    }

    const body = {
      ...task
    };
    delete body.id;
    delete body.version;
    const updateResponse = await fetch(`/api/v1/admin/tasks/${id}/`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrf_token,
      },
      body: JSON.stringify({
        ...body,
        checker_type: checkerType,
        version,
      }),
    });
    return {
      status: updateResponse.status
    };
  }, {
    id,
    checkerType
  });

  expect(result.status).toBe(200);
}

async function disableTeam(page: Page, id: string) {
  await page.goto(`/admin/team/${id}`);
  const active = page.getByLabel("Активна");
  await expect(active).toBeVisible();
  if (await active.getAttribute("aria-checked") === "true") {
    await active.uncheck();
    await page.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(page.getByTestId("admin-notification")).toContainText("Команда отключена");
  }
}

async function disableTask(page: Page, id: string) {
  await page.goto(`/admin/task/${id}`);
  const active = page.getByLabel("Сервис активен");
  await expect(active).toBeVisible();
  if (await active.getAttribute("aria-checked") === "true") {
    await active.uncheck();
    await page.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(page.getByTestId("admin-notification")).toContainText("Сервис отключён");
  }
}

test("team editors retain a stale draft until an explicit successful reload", async ({ browser }) => {
  const context = await createE2EContext(browser);
  const first = await context.newPage();
  let teamId: string | null = null;

  try {
    await loginAsAdmin(first, await readAdminCredentials());
    const suffix = uniqueSuffix();
    const originalName = `Version team ${suffix}`;
    await first.goto("/admin/team/create");
    await first.getByLabel("Название команды", {
      exact: true
    }).fill(originalName);
    await first.getByLabel("IP-адрес", {
      exact: true
    }).fill(`192.0.2.${Math.floor(Math.random() * 254) + 1}`);
    await first.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(first).toHaveURL(/\/admin\/team\/[0-9a-f-]+$/i);
    teamId = entityId(first, "team");

    const second = await context.newPage();
    await second.goto(`/admin/team/${teamId}`);
    const firstName = first.getByLabel("Название команды", {
      exact: true
    });
    const secondName = second.getByLabel("Название команды", {
      exact: true
    });
    await expect(firstName).toHaveValue(originalName);
    await expect(secondName).toHaveValue(originalName);

    const losingDraft = `Draft ${suffix}`;
    const winningSave = `Saved elsewhere ${suffix}`;
    await firstName.fill(losingDraft);
    await secondName.fill(winningSave);
    await second.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(second.getByTestId("admin-notification")).toContainText("Команда сохранена");

    await first.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(first.getByRole("alert")).toContainText("Другой администратор уже сохранил эту запись");
    await expect(firstName).toHaveValue(losingDraft);
    await expect(first.getByRole("button", {
      name: "Сохранить",
      exact: true
    })).toBeDisabled();

    let failNextReload = true;
    await first.route(`**/api/v1/admin/teams/${teamId}/`, async (route) => {
      if (route.request().method() === "GET" && failNextReload) {
        failNextReload = false;
        await route.fulfill({
          status: 503,
          json: {
            error: "Temporary read failure"
          }
        });
        return;
      }

      await route.continue();
    });
    const reload = first.getByRole("button", {
      name: "Загрузить актуальную версию и заменить мой черновик",
      exact: true,
    });
    await reload.click();
    await expect(first.getByRole("alert")).toContainText("Черновик сохранён в форме");
    await expect(firstName).toHaveValue(losingDraft);

    await reload.click();
    await expect(firstName).toHaveValue(winningSave);
    await expect(first.getByRole("alert")).toHaveCount(0);

    const recoveredName = `Recovered ${suffix}`;
    await firstName.fill(recoveredName);
    await first.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(first.getByTestId("admin-notification")).toContainText("Команда сохранена");
  } finally {
    try {
      if (teamId) {
        await disableTeam(first, teamId);
      }
    } finally {
      await context.close();
    }
  }
});

test("task editors retain a stale draft until an explicit successful reload", async ({ browser }) => {
  const context = await createE2EContext(browser);
  const first = await context.newPage();
  let taskId: string | null = null;

  try {
    await loginAsAdmin(first, await readAdminCredentials());
    const suffix = uniqueSuffix();
    const originalName = `Version service ${suffix}`;
    await first.goto("/admin/task/create");
    await first.getByLabel("Название сервиса", {
      exact: true
    }).fill(originalName);
    await first.getByLabel("Путь к чекеру", {
      exact: true
    }).fill(`checkers/${suffix}.py`);
    await first.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(first).toHaveURL(/\/admin\/task\/[0-9a-f-]+$/i);
    taskId = entityId(first, "task");

    const second = await context.newPage();
    await second.goto(`/admin/task/${taskId}`);
    const firstName = first.getByLabel("Название сервиса", {
      exact: true
    });
    const secondName = second.getByLabel("Название сервиса", {
      exact: true
    });
    await expect(firstName).toHaveValue(originalName);
    await expect(secondName).toHaveValue(originalName);

    const losingDraft = `Draft ${suffix}`;
    const winningSave = `Saved elsewhere ${suffix}`;
    await firstName.fill(losingDraft);
    await secondName.fill(winningSave);
    await second.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(second.getByTestId("admin-notification")).toContainText("Сервис сохранён");
    await setTaskCheckerType(second, taskId, "hackerdom_nfr");

    await first.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(first.getByRole("alert")).toContainText("Другой администратор уже сохранил эту запись");
    await expect(firstName).toHaveValue(losingDraft);
    await expect(first.getByRole("button", {
      name: "Сохранить",
      exact: true
    })).toBeDisabled();

    let failNextReload = true;
    await first.route(`**/api/v1/admin/tasks/${taskId}/`, async (route) => {
      if (route.request().method() === "GET" && failNextReload) {
        failNextReload = false;
        await route.fulfill({
          status: 503,
          json: {
            error: "Temporary read failure"
          }
        });
        return;
      }

      await route.continue();
    });
    const reload = first.getByRole("button", {
      name: "Загрузить актуальную версию и заменить мой черновик",
      exact: true,
    });
    await reload.click();
    await expect(first.getByRole("alert")).toContainText("Черновик сохранён в форме");
    await expect(firstName).toHaveValue(losingDraft);

    await reload.click();
    await expect(firstName).toHaveValue(winningSave);
    const checkerType = first.getByRole("combobox", {
      name: "Тип чекера"
    });
    await expect(checkerType).toHaveValue("hackerdom_nfr");
    await expect(checkerType.locator('option[value="hackerdom_nfr"]')).toHaveCount(1);
    await expect(first.getByRole("alert")).toHaveCount(0);

    const recoveredName = `Recovered ${suffix}`;
    await firstName.fill(recoveredName);
    await first.getByRole("button", {
      name: "Сохранить",
      exact: true
    }).click();
    await expect(first.getByTestId("admin-notification")).toContainText("Сервис сохранён");
  } finally {
    try {
      if (taskId) {
        await disableTask(first, taskId);
      }
    } finally {
      await context.close();
    }
  }
});
