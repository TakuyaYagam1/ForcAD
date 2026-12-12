import { expect, test, type Page } from "@playwright/test";

const demoTargetName = "Demo Test Target";

async function expectDemoTeams(page: Page) {
  const target = page.getByRole("region", {
    name: "Test target",
  });
  await expect(target.getByRole("heading", {
    name: "Test target",
    exact: true,
  })).toBeVisible();
  await expect(target.locator("p")).toHaveText([
    "Use the NPC to verify flag submission.",
    "NPC flags are accepted without points.",
  ]);
  await expect(target).not.toContainText("10.10.255.8");
  await expect(target.locator(".team-card, .team-ip")).toHaveCount(0);

  const ranked = page.locator(".teams-leaders .team-card, .teams-roster .team-card");
  await expect(ranked).toHaveCount(22);
  await expect(ranked.filter({
    hasText: demoTargetName,
  })).toHaveCount(0);
  await expect(page.getByRole("region", {
    name: "Top teams",
  }).locator(".team-card")).toHaveCount(3);
  await expect(page.getByRole("region", {
    name: "Other teams",
  }).locator(".team-card")).toHaveCount(19);

  const ranks = await ranked.evaluateAll((cards) => {
    return cards.map((card) => {
      return card.getAttribute("data-rank");
    });
  });
  expect(ranks).toEqual(Array.from({
    length: 22,
  }, (_, index) => {
    return String(index + 1);
  }));

  const targetPrecedesPodium = await target.evaluate((element) => {
    const podium = document.querySelector(".teams-leaders");
    return podium !== null && Boolean(
      element.compareDocumentPosition(podium) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
  expect(targetPrecedesPodium).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });
});
test("public Rules link stays right of the game status at desktop and mobile widths", async ({ page }) => {
  await page.goto("/teams?demo=1");
  const status = page.locator(".site-header .header-status");
  const rules = page.getByRole("banner").getByRole("link", {
    name: "Rules",
    exact: true,
  });

  for (const width of [1440, 390]) {
    await page.setViewportSize({
      width,
      height: 900,
    });
    await expect(rules).toBeVisible();
    const statusBox = await status.boundingBox();
    const rulesBox = await rules.boundingBox();
    expect(statusBox).not.toBeNull();
    expect(rulesBox).not.toBeNull();
    expect(rulesBox!.x).toBeGreaterThanOrEqual(statusBox!.x + statusBox!.width - 1);
    expect(rulesBox!.y).toBeLessThan(statusBox!.y + statusBox!.height + 1);
  }
});

test("demo NPC appears above the ranked teams without requiring lifecycle controls", async ({ page }) => {
  await page.goto("/teams?demo=1");
  await expectDemoTeams(page);
});

test("demo teams keep the NPC test target outside the rankings before start and after reset", async ({ page }) => {
  await page.goto("/teams?demo=1");
  await expectDemoTeams(page);

  await page.getByRole("link", {
    name: "Scoreboard",
    exact: true,
  }).click();
  await expect(page.locator(".scoreboard-row")).toHaveCount(22);
  await expect(page.locator(".service-first-blood")).toHaveCount(5);

  await page.getByRole("button", {
    name: "Before start",
    exact: true,
  }).click();
  await expect(page.locator(".demo-panel [role=status]")).toHaveText("Waiting for the scheduled start");
  await expect(page.locator(".service-first-blood")).toHaveCount(0);
  await expect(page.locator(".scoreboard-row")).toHaveCount(22);

  await page.getByRole("link", {
    name: "Teams",
    exact: true,
  }).click();
  await expectDemoTeams(page);

  await page.getByRole("link", {
    name: "Scoreboard",
    exact: true,
  }).click();
  await page.getByRole("button", {
    name: "Reset",
    exact: true,
  }).click();
  await expect(page.locator(".demo-panel [role=status]")).toHaveText("Original data restored");
  await expect(page.locator(".service-first-blood")).toHaveCount(5);
  await expect(page.locator(".scoreboard-row")).toHaveCount(22);

  await page.getByRole("link", {
    name: "Teams",
    exact: true,
  }).click();
  await expectDemoTeams(page);
});

test("demo rank shuffles and capture events exclude the NPC", async ({ page }) => {
  await page.goto("/?demo=1");
  const ranked = page.locator(".scoreboard-row");
  await expect(ranked).toHaveCount(22);

  await page.getByRole("button", {
    name: "Shuffle ranks",
    exact: true,
  }).click();
  await expect(ranked).toHaveCount(22);
  await expect(ranked.filter({
    hasText: demoTargetName,
  })).toHaveCount(0);

  await page.getByRole("button", {
    name: "New event",
    exact: true,
  }).click();
  await page.getByRole("link", {
    name: "Events",
    exact: true,
  }).click();

  const events = page.locator(".event-item");
  await expect(events.filter({
    hasText: demoTargetName,
  })).toHaveCount(0);
  const recent = page.getByRole("region", {
    name: "Recent competition events",
  });
  await expect(recent.locator(".event-item").filter({
    hasText: "United Arab Emirates",
  }).first()).toBeVisible();
});
