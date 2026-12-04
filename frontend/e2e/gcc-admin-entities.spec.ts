import { expect, test, type Page } from "@playwright/test";
import { loginAsAdmin, readAdminCredentials } from "./support";

// Run only against the generated, private native fixture. The public demo is read-only.
test.beforeEach(async ({ context, baseURL }) => {
  expect(new URL(baseURL!).port).not.toBe("4179");
  expect(process.env.FORCAD_E2E_ADMIN_ENV_FILE).toBeTruthy();
  await context.addInitScript(() => localStorage.setItem("forcad-language", "en"));
});

function responseFor(page: Page, path: string, method: string) {
  return page.waitForResponse(response => new URL(response.url()).pathname === path
    && response.request().method() === method);
}

async function save(page: Page, path: string, method = "PUT") {
  const response = responseFor(page, path, method);
  await page.getByRole("button", {
    name: "Save",
    exact: true
  }).click();
  expect((await response).status()).toBe(method === "POST" ? 201 : 200);
}

async function batch(page: Page, kind: "teams" | "services", name: string, action: "Enable" | "Disable") {
  await page.goto(`/admin/${kind}`);
  const row = page.getByRole("listitem").filter({
    has: page.getByRole("link", {
      name,
      exact: true
    })
  });
  await row.getByRole("checkbox", {
    name: `Select ${name}`,
    exact: true
  }).check();
  const trigger = page.getByRole("button", {
    name: `${action} selected (1)`,
    exact: true
  });
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: `${action} selected records (1)?`,
    exact: true
  });
  await expect(dialog.getByRole("button", {
    name: "Cancel",
    exact: true
  })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  const endpoint = kind === "teams" ? "teams" : "tasks";
  const response = responseFor(page, `/api/v1/admin/${endpoint}/${action === "Enable" ? "activate" : "deactivate"}/`, "POST");
  await dialog.getByRole("button", {
    name: `${action} (1)`,
    exact: true
  }).click();
  expect((await response).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await expect(row.getByText(action === "Enable" ? "Active" : "Disabled", {
    exact: true
  })).toBeVisible();
  await expect(row.getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByTestId("admin-notification")).toHaveText(`${action === "Enable" ? "Enabled" : "Disabled"} ${kind}: 1.`);
}

test("GCC live protected routes, rejected login, session persistence and logout", async ({ page }) => {
  const credentials = await readAdminCredentials();
  await page.goto("/admin/team/create");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.getByLabel("Username", {
    exact: true
  }).fill(credentials.username);
  await page.getByLabel("Password", {
    exact: true
  }).fill(`${credentials.password}-invalid`);
  await page.getByRole("button", {
    name: "Sign in",
    exact: true
  }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.getByLabel("Password", {
    exact: true
  }).fill(credentials.password);
  const login = responseFor(page, "/api/v1/admin/login/", "POST");
  await page.getByRole("button", {
    name: "Sign in",
    exact: true
  }).click();
  expect((await login).status()).toBe(200);
  await expect(page.getByRole("heading", {
    name: "Create team",
    exact: true
  })).toBeVisible();
  await page.goto("/admin/scoreboard");
  const session = responseFor(page, "/api/v1/admin/status/", "GET");
  await page.reload();
  expect((await session).status()).toBe(200);
  const navigation = page.getByRole("navigation", {
    name: "Admin sections",
    exact: true
  });
  for (const [label, path] of [["Teams", "teams"], ["Services", "services"], ["Game", "scoreboard"]]) {
    await navigation.getByRole("link", {
      name: label,
      exact: true
    }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/${path}$`));
  }
  const logout = responseFor(page, "/api/v1/admin/logout/", "POST");
  await page.locator("header").getByRole("button", {
    name: "Sign out",
    exact: true
  }).click();
  expect((await logout).status()).toBe(200);
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.goto("/admin/task/create");
  await expect(page).toHaveURL(/\/admin\/login$/);
});

for (const kind of ["team", "task"] as const) {
  test(`GCC live ${kind} creation, validation, stale draft reload and batch restoration`, async ({ page, context }) => {
    await loginAsAdmin(page, await readAdminCredentials());
    const runtime = await page.request.get("/api/v1/client/status/");
    expect((await runtime.json() as {
      phase: string
    }).phase).toBe("waiting");
    const suffix = `${Date.now()}-${kind}`;
    const original = `Audit ${suffix}`;
    const field = kind === "team" ? "Country" : "Service name";
    const endpoint = kind === "team" ? "teams" : "tasks";
    const collection = kind === "team" ? "teams" : "services";
    let id: string | undefined;

    try {
      await page.goto(`/admin/${kind}/create`);
      await expect(page.getByRole("heading", {
        name: kind === "team" ? "Create team" : "Create service",
        exact: true
      })).toBeVisible();
      await page.getByLabel(field, {
        exact: true
      }).fill(original);
      if (kind === "team") {
        await page.getByLabel("IP address", {
          exact: true
        }).fill("invalid-ip");
        await page.getByRole("button", {
          name: "Save",
          exact: true
        }).click();
        await expect(page.getByRole("alert")).toHaveText("Enter a valid IPv4 or IPv6 address.");
        await page.getByLabel("IP address", {
          exact: true
        }).fill("192.0.2.210");
        await expect(page.getByLabel("Team token (created by the server)", {
          exact: true
        })).toHaveAttribute("readonly", "");
      } else {
        await page.getByLabel("Checker path", {
          exact: true
        }).fill("example/checker.py");
        await page.getByLabel("Places", {
          exact: true
        }).fill("0");
        await page.getByRole("button", {
          name: "Save",
          exact: true
        }).click();
        await expect(page.getByRole("alert")).toContainText("Places: enter a whole number from 1");
        await page.getByLabel("Places", {
          exact: true
        }).fill("1");
      }

      await save(page, `/api/v1/admin/${endpoint}/`, "POST");
      await expect(page).toHaveURL(new RegExp(`/admin/${kind}/[0-9a-f-]+$`));
      id = new URL(page.url()).pathname.split("/").at(-1)!;
      await expect(page.getByTestId("admin-notification")).toHaveText(kind === "team" ? "Team added." : "Service added.");
      if (kind === "team") {
        await expect(page.getByLabel("Team kind", {
          exact: true
        })).toBeDisabled();
        await expect(page.getByLabel("Team token", {
          exact: true
        })).toHaveValue(/^[0-9a-f]{16}$/);
      }

      const second = await context.newPage();
      await second.goto(`/admin/${kind}/${id}`);
      await expect(second.getByLabel(field, {
        exact: true
      })).toHaveValue(original);
      await page.getByLabel(field, {
        exact: true
      }).fill(`Draft ${suffix}`);
      const currentName = `Saved ${suffix}`;
      await second.getByLabel(field, {
        exact: true
      }).fill(currentName);
      await save(second, `/api/v1/admin/${endpoint}/${id}/`);
      const conflict = responseFor(page, `/api/v1/admin/${endpoint}/${id}/`, "PUT");
      await page.getByRole("button", {
        name: "Save",
        exact: true
      }).click();
      expect((await conflict).status()).toBe(409);
      await expect(page.getByRole("alert")).toContainText("Another administrator saved this record first.");
      await expect(page.getByLabel(field, {
        exact: true
      })).toHaveValue(`Draft ${suffix}`);
      await expect(page.getByRole("button", {
        name: "Save",
        exact: true
      })).toBeDisabled();
      await page.getByRole("button", {
        name: "Load latest version and discard my draft",
        exact: true
      }).click();
      await expect(page.getByLabel(field, {
        exact: true
      })).toHaveValue(currentName);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await second.close();
      await batch(page, collection, currentName, "Disable");
      await batch(page, collection, currentName, "Enable");
      await page.goto(`/admin/${kind}/${id}`);
      await expect(page.getByLabel(field, {
        exact: true
      })).toHaveValue(currentName);
      await expect(page.getByLabel(kind === "team" ? "Active" : "Service active", {
        exact: true
      })).toBeChecked();
    } finally {
      // Retain audit records but keep the fixture's active inventory unchanged.
      if (id) {
        await page.goto(`/admin/${kind}/${id}`);
        const active = page.getByLabel(kind === "team" ? "Active" : "Service active", {
          exact: true
        });
        await expect(active).toBeVisible();
        if (await active.isChecked()) {
          await active.uncheck();
          await save(page, `/api/v1/admin/${endpoint}/${id}/`);
        }
      }
    }
  });
}

test("GCC live team statistics and checker filters expose waiting-game empty states", async ({ page }) => {
  await loginAsAdmin(page, await readAdminCredentials());
  await page.goto("/admin/teams");
  const team = page.getByRole("combobox", {
    name: "Team",
    exact: true
  });
  await team.selectOption({
    label: "first"
  });
  const selected = await team.inputValue();
  await page.getByRole("tab", {
    name: "Events",
    exact: true
  }).click();
  await expect(team).toHaveValue(selected);
  await expect(page.getByText("No events match the selected team.", {
    exact: true
  })).toBeVisible();
  await page.getByRole("tab", {
    name: "Statistics",
    exact: true
  }).click();
  await expect(team).toHaveValue(selected);
  await expect(page.getByText("No data for completed rounds yet.", {
    exact: true
  })).toBeVisible();
  await page.goto("/admin/services");
  const checkers = page.getByRole("region", {
    name: "Checkers",
    exact: true
  });
  await checkers.getByRole("combobox", {
    name: "Team / server",
    exact: true
  }).selectOption(selected);
  await checkers.getByRole("combobox", {
    name: "Service",
    exact: true
  }).selectOption({
    label: "example"
  });
  await expect(checkers.getByRole("spinbutton", {
    name: "Round to inspect",
    exact: true
  })).toBeVisible();
  await expect(checkers.getByText("No checker execution data is available. Showing published round results below.", {
    exact: true
  })).toBeVisible();
  await expect(checkers.getByRole("alert")).toHaveCount(0);
});
