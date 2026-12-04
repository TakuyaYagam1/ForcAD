import { expect, test } from "@playwright/test";
import { currentRuntime, loginAsAdmin, readAdminCredentials } from "./support";

test("GCC native final match starts, ends, and leaves focus on the game controls", async ({ page }) => {
  // Ending a final match is permanent. This file runs last on a disposable deployment.
  const baseURL = process.env.FORCAD_E2E_BASE_URL;
  expect(process.env.FORCAD_E2E_PROJECT).toMatch(/^forcad-deployment-/);
  expect(baseURL).toBeTruthy();
  expect(new URL(baseURL!).port).not.toBe("4179");
  expect(process.env.FORCAD_E2E_DEMO).not.toBe("1");

  await loginAsAdmin(page, await readAdminCredentials());
  expect(await currentRuntime(page)).toMatchObject({
    phase: "waiting",
    practice: false,
  });
  const controls = page.getByRole("region", {
    name: "Game controls",
    exact: true,
  });
  const confirm = async (label: string) => {
    await controls.getByRole("button", {
      name: label,
      exact: true,
    }).press("Enter");
    const dialog = page.getByRole("dialog", {
      name: `${label}?`,
      exact: true,
    });
    await expect(dialog.getByRole("button", {
      name: "Cancel",
      exact: true,
    })).toBeFocused();
    await dialog.getByRole("button", {
      name: label,
      exact: true,
    }).press("Enter");
    await expect(dialog).toHaveCount(0);
  };

  await confirm("Start final game");
  await expect.poll(() => currentRuntime(page)).toMatchObject({
    phase: "running",
    practice: false,
  });
  await confirm("End game");
  await expect.poll(() => currentRuntime(page)).toMatchObject({
    phase: "finished",
    practice: false,
  });
  await expect(controls).toBeFocused();
  await expect(controls.getByRole("button", {
    name: "Pause",
    exact: true,
  })).toBeDisabled();
  await page.reload();
  expect(await currentRuntime(page)).toMatchObject({
    phase: "finished",
    practice: false,
  });
});
