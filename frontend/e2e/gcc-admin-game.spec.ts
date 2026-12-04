import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { currentRuntime, loginAsAdmin, readAdminCredentials, resetPractice } from "./support";

async function openSettings(page: Page) {
  await page.getByTestId("game-settings-trigger").click();
  await expect(page.getByTestId("game-settings-form")).toBeVisible();
}

async function confirmAction(page: Page, name: string) {
  await page.getByRole("button", {
    name,
    exact: true
  }).click();
  await page.getByRole("dialog").getByRole("button", {
    name,
    exact: true
  }).click();
}

test("GCC native clean backup export, validation and restore", async ({ browser }) => {
  // This scenario deliberately mutates a clean, private deployment. Never run on the demo.
  const baseURL = process.env.FORCAD_E2E_BASE_URL;
  expect(process.env.FORCAD_E2E_PROJECT).toMatch(/^forcad-deployment-/);
  expect(baseURL).toBeTruthy();
  expect(new URL(baseURL!).port).not.toBe("4179");
  expect(process.env.FORCAD_E2E_DEMO).not.toBe("1");
  const context = await browser.newContext({
    baseURL
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });

  try {
    await loginAsAdmin(page, await readAdminCredentials());
    await test.step("export a real clean archive, validate uploads and restore it", async () => {
      await openSettings(page);
      const panel = page.getByRole("region", {
        name: "Backup",
        exact: true
      });
      const exportButton = panel.getByRole("button", {
        name: "Export .tar.gz",
        exact: true
      });
      const name = panel.getByLabel("Short event name (letters, digits, hyphen or underscore)");
      await name.fill("invalid event name");
      await expect(exportButton).toBeDisabled();
      await name.fill("gcc-admin-audit");
      const [download] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
      expect(download.suggestedFilename()).toMatch(/gcc-admin-audit.*\.tar\.gz$/);
      const path = await download.path();
      expect(path).not.toBeNull();
      const archive = await readFile(path!);
      expect(archive.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
      const fileInput = panel.locator('input[type="file"]');
      await fileInput.setInputFiles({
        name: "wrong.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("invalid")
      });
      await expect(panel.getByRole("alert")).toHaveText("Choose a .tar.gz archive of up to 256 MB.");
      await fileInput.setInputFiles({
        name: "damaged.tar.gz",
        mimeType: "application/gzip",
        buffer: Buffer.from("not an archive")
      });
      await expect(panel.getByRole("alert")).toContainText("Could not read the backup");
      await expect(panel.getByRole("button", {
        name: "Restore game",
        exact: true
      })).toHaveCount(0);
      await fileInput.setInputFiles({
        name: download.suggestedFilename(),
        mimeType: "application/gzip",
        buffer: archive
      });
      await expect(panel.getByText(/gcc-admin-audit\. Round 0,/)).toBeVisible();
      const restore = panel.getByRole("button", {
        name: "Restore game",
        exact: true
      });
      await expect(restore).toBeEnabled();
      const restored = page.waitForResponse((response) => response.url().includes("/admin/backup/restore/") && response.request().method() === "POST");
      await restore.click();
      expect((await restored).ok()).toBe(true);
      await expect(page.getByTestId("admin-notification")).toContainText("Competition restored from backup.");
      await expect(page.getByTestId("game-settings-form")).toHaveCount(0);
      await download.delete();
    });

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("GCC native game administration: settings, practice recovery and announcement", async ({ browser }) => {
  test.setTimeout(360_000);
  // This scenario deliberately mutates a clean, private deployment. Never run on the demo.
  const baseURL = process.env.FORCAD_E2E_BASE_URL;
  expect(process.env.FORCAD_E2E_PROJECT).toMatch(/^forcad-deployment-/);
  expect(baseURL).toBeTruthy();
  expect(new URL(baseURL!).port).not.toBe("4179");
  expect(process.env.FORCAD_E2E_DEMO).not.toBe("1");
  const context = await browser.newContext({
    baseURL
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  let practiceStarted = false;

  try {
    await loginAsAdmin(page, await readAdminCredentials());
    expect(await currentRuntime(page)).toMatchObject({
      phase: "waiting",
      practice: false,
      reset_pending: false
    });

    await test.step("validate and persist waiting settings across reload", async () => {
      await openSettings(page);
      await page.getByTestId("game-settings-hardness").fill("1");
      await page.getByTestId("game-settings-submit").click();
      await expect(page.getByText("Enter a finite number greater than 1.", {
        exact: true
      })).toBeVisible();
      await page.getByTestId("game-settings-hardness").fill("2");
      await page.getByTestId("game-settings-extra-checks").fill("0");
      await page.getByTestId("game-settings-round-time").fill("3");
      await page.getByTestId("game-settings-rounds").fill("1000");
      // A distant schedule keeps practice isolated from automatic final start.
      await page.getByTestId("game-settings-start-time").fill("2099-01-01T12:00");
      await page.getByTestId("game-settings-submit").click();
      await expect(page.getByTestId("admin-notification")).toContainText("Settings saved.");
      await page.reload();
      await openSettings(page);
      await expect(page.getByTestId("game-settings-round-time")).toHaveValue("3");
      await expect(page.getByTestId("game-settings-rounds")).toHaveValue("1000");
      await expect(page.getByTestId("game-settings-hardness")).toHaveValue("2");
      await page.getByTestId("game-settings-cancel").click();
    });

    await test.step("start practice, lock immutable settings and pause after completed rounds", async () => {
      await confirmAction(page, "Start practice game");
      practiceStarted = true;
      await expect.poll(() => currentRuntime(page)).toMatchObject({
        phase: "running",
        practice: true
      });
      await openSettings(page);
      await expect(page.getByLabel("Flag lifetime, rounds", {
        exact: true
      })).toBeDisabled();
      await expect(page.getByTestId("game-settings-mode")).toBeDisabled();
      await expect(page.getByTestId("game-settings-start-time")).toBeDisabled();
      await expect(page.getByTestId("game-settings-round-time")).toBeEnabled();
      await page.getByTestId("game-settings-rounds").fill("1200");
      await page.getByTestId("game-settings-submit").click();
      await expect(page.getByTestId("admin-notification")).toContainText("Settings saved.");
      await page.getByTestId("game-settings-cancel").click();
      await expect.poll(async () => {
        const runtime = await currentRuntime(page) as Awaited<ReturnType<typeof currentRuntime>> & {
          round: number
        };
        return runtime.round;
      }, {
        timeout: 120_000
      }).toBeGreaterThanOrEqual(4);
      await page.getByRole("button", {
        name: "Pause",
        exact: true
      }).click();
      await expect(page.getByRole("button", {
        name: "Resume",
        exact: true
      })).toBeEnabled();
      await expect.poll(() => currentRuntime(page)).toMatchObject({
        phase: "paused",
        practice: true
      });
    });

    await test.step("inspect completed checker matrix and drill down to a team round", async () => {
      await page.getByRole("navigation", {
        name: "Admin sections"
      }).getByRole("link", {
        name: "Services",
        exact: true
      }).click();
      const checkers = page.getByRole("region", {
        name: "Checkers",
        exact: true
      });
      await checkers.getByRole("combobox", {
        name: /^Team \/ server/
      }).selectOption("all");
      const matrix = checkers.getByRole("table", {
        name: "Checker results by team and round",
        exact: true
      });
      await expect(matrix).toBeVisible();
      const cell = matrix.getByRole("button", {
        name: /^first, round /
      }).first();
      const label = await cell.getAttribute("aria-label");
      const round = label?.match(/round (\d+):/)?.[1];
      expect(round).toBeTruthy();
      await cell.click();
      await expect(checkers.getByLabel("Round to inspect", {
        exact: true
      })).toHaveValue(round!);
      await expect(checkers.getByRole("combobox", {
        name: /^Team \/ server/
      })).not.toHaveValue("all");
      await expect(checkers.getByRole("article", {
        name: "example",
        exact: true
      })).toBeVisible();
      await expect(checkers.getByText("Results / scheduled maximum. Some actions may not run.", {
        exact: true
      })).toBeVisible();
      await page.getByRole("navigation", {
        name: "Admin sections"
      }).getByRole("link", {
        name: "Game",
        exact: true
      }).click();
      await expect(page.getByRole("button", {
        name: "Resume",
        exact: true
      })).toBeEnabled();
    });

    await test.step("preview rollback, download backup and execute while remaining paused", async () => {
      const before = await currentRuntime(page) as Awaited<ReturnType<typeof currentRuntime>> & {
        round: number;
        generation: number
      };
      await page.getByRole("button", {
        name: "Roll back round",
        exact: true
      }).click();
      const dialog = page.getByRole("dialog", {
        name: "Round rollback",
        exact: true
      });
      const target = dialog.getByLabel("Roll back to the end of round", {
        exact: true
      });
      await expect(target).toBeVisible();
      const targetRound = Number(await target.inputValue());
      expect(targetRound).toBeGreaterThan(0);
      expect(targetRound).toBeLessThan(before.round);
      const confirm = dialog.getByRole("button", {
        name: "Confirm rollback",
        exact: true
      });
      await expect(confirm).toBeDisabled();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        dialog.getByRole("button", {
          name: "Download backup",
          exact: true
        }).click(),
      ]);
      expect(download.suggestedFilename()).toMatch(/pre-rollback.*\.tar\.gz$/);
      expect(await download.failure()).toBeNull();
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel("I saved the backup archive", {
        exact: true
      }).check();
      await confirm.click();
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => currentRuntime(page)).toMatchObject({
        phase: "paused",
        practice: true,
        round: targetRound
      });
      const after = await currentRuntime(page) as typeof before;
      expect(after.generation).toBeGreaterThan(before.generation);
      await download.delete();
      await page.getByRole("button", {
        name: "Resume",
        exact: true
      }).click();
      await expect.poll(() => currentRuntime(page)).toMatchObject({
        phase: "running",
        practice: true
      });
      await confirmAction(page, "End practice game");
      await resetPractice(page);
      practiceStarted = false;
      await expect(page.getByRole("button", {
        name: "Start practice game",
        exact: true
      })).toBeEnabled();
      await openSettings(page);
      await expect(page.getByTestId("game-settings-rounds")).toHaveValue("1200");
      await expect(page.getByTestId("game-settings-mode")).toBeEnabled();
      await page.getByTestId("game-settings-cancel").click();
    });

    await test.step("publish an announcement and verify it in the public Events feed", async () => {
      await page.getByRole("button", {
        name: "Publish announcement",
        exact: true
      }).click();
      const dialog = page.getByRole("dialog", {
        name: "Publish announcement",
        exact: true
      });
      const title = "GCC isolated admin audit";
      const body = "Practice recovery completed. Welcome teams.";
      await dialog.getByLabel("Announcement title", {
        exact: true
      }).fill(title);
      await dialog.getByLabel("Announcement text", {
        exact: true
      }).fill(body);
      await expect(dialog.getByRole("region", {
        name: "Publication preview",
        exact: true
      })).toContainText(body);
      await dialog.getByRole("button", {
        name: "Publish announcement",
        exact: true
      }).click();
      await expect(dialog.getByRole("status")).toHaveText("Announcement published.");
      const publicPage = await context.newPage();
      await publicPage.goto("/");
      await publicPage.getByRole("navigation", {
        name: "Main navigation"
      }).getByRole("link", {
        name: "Events",
        exact: true
      }).click();
      await expect(publicPage.getByText(title, {
        exact: true
      })).toBeVisible();
      await expect(publicPage.getByText(body, {
        exact: true
      })).toBeVisible();
    });
    expect(errors).toEqual([]);
  } finally {
    if (practiceStarted) {
      await resetPractice(page);
    }

    await context.close();
  }
});
