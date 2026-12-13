import { expect, test } from "@playwright/test";

interface RulesFixture {
  config: {
    flag_lifetime: number;
    game_hardness: number;
    inflation: boolean;
    volga_attacks_mode: boolean;
    round_time: number;
    rounds: number | null;
    mode: "classic" | "blitz";
  };
  runtime: {
    phase: "waiting" | "running" | "paused" | "finished";
    round: number;
    round_time: number;
    round_waiting: boolean;
  };
  extra_checks: number;
  services: Array<{
    name: string;
    initial_fp: number;
  }>;
  limits: {
    max_batch_size: number;
    team_flag_rate: number;
    team_flag_burst: number;
    ip_request_rate: number | null;
  };
  scoring_examples: Array<{
    attacker_fp: number;
    victim_fp: number;
    gain_fp: number;
    loss_fp: number;
  }>;
}

function createRules(phase: RulesFixture["runtime"]["phase"]): RulesFixture {
  return {
    config: {
      flag_lifetime: 3,
      game_hardness: 10,
      inflation: false,
      volga_attacks_mode: false,
      round_time: 60,
      rounds: 300,
      mode: "classic",
    },
    runtime: {
      phase,
      round: phase === "waiting" ? 0 : 8,
      round_time: 60,
      round_waiting: false,
    },
    extra_checks: 0,
    services: [{
      name: "Vault",
      initial_fp: 2500,
    }],
    limits: {
      max_batch_size: 100,
      team_flag_rate: 200,
      team_flag_burst: 500,
      ip_request_rate: 200,
    },
    scoring_examples: [
      {
        attacker_fp: 2500,
        victim_fp: 2500,
        gain_fp: 79.0569,
        loss_fp: 79.0569,
      },
      {
        attacker_fp: 10,
        victim_fp: 10,
        gain_fp: 10,
        loss_fp: 10,
      },
    ],
  };
}

test("rules fade in for one second and respect reduced motion", async ({ page }) => {
  await page.emulateMedia({
    reducedMotion: "no-preference",
  });
  await page.goto("/rules?demo=1");
  const rules = page.getByRole("article");
  const durations = () => {
    return rules.evaluate((element) => {
      return element.getAnimations().map((animation) => {
        return animation.effect?.getTiming().duration;
      });
    });
  };
  await expect.poll(durations, {
    intervals: [25, 50],
  }).toContain(1000);

  await page.emulateMedia({
    reducedMotion: "reduce",
  });
  await page.reload();
  await expect(rules).toBeVisible();
  expect(await durations()).toEqual([]);
  await expect(rules).toHaveCSS("opacity", "1");
});

test("public rules stay available across phases and refresh live settings", async ({ page }) => {
  let rules = createRules("waiting");
  const refreshWindow = 31_000;

  await page.clock.install();
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });
  await page.route("**/api/v1/rules**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(rules),
    });
  });

  await page.goto("/rules?demo=0");
  await expect(page.getByRole("heading", {
    name: "Game rules",
    exact: true,
  })).toBeVisible();
  await expect(page.locator(".header-brand").getByRole("link", {
    name: "Rules",
    exact: true,
  })).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".rules-fact").filter({
    hasText: "Round duration (seconds)",
  })).toContainText("60");
  await expect(page.getByText("The updated duration takes effect from the next round.", {
    exact: true,
  })).toBeHidden();
  const limits = page.getByRole("region", {
    name: "API limits",
  });
  await expect(limits.getByText(/Public \/api\/ reads per IP \(excluding \/flags\)/)).toBeVisible();
  await expect(limits.getByText(/150 requests\/s, burst 60/)).toBeVisible();
  await expect(limits.getByText("200 requests per second", {
    exact: true
  })).toBeVisible();

  await expect(page.getByRole("heading", {
    name: "Scoring",
    exact: true,
  })).toBeVisible();
  await expect(page.getByText("gain = loss", {
    exact: true,
  })).toBeVisible();
  await expect(page.getByText(/10 points without inflation or 79\.06 with inflation/)).toBeVisible();
  await expect(page.getByRole("heading", {
    name: "Submitting flags",
    exact: true,
  })).toBeVisible();
  await expect(page.getByText("PUT /flags", {
    exact: true,
  })).toBeVisible();

  const phases = [
    ["running", 301],
    ["paused", 302],
    ["finished", 303],
  ] as const;
  for (const [phase, rounds] of phases) {
    rules = {
      ...rules,
      config: {
        ...rules.config,
        rounds,
      },
      runtime: {
        ...rules.runtime,
        phase,
      },
    };
    await page.clock.fastForward(refreshWindow);
    await expect(page.locator(".rules-fact").filter({
      hasText: "Round limit (rounds)",
    })).toContainText(String(rounds));
  }

  rules = {
    ...rules,
    config: {
      ...rules.config,
      round_time: 90,
    },
    runtime: {
      ...rules.runtime,
      phase: "running",
    },
  };
  const currentDurationFact = page.locator(".rules-fact").filter({
    hasText: "Current round (seconds)",
  });
  const nextDurationFact = page.locator(".rules-fact").filter({
    hasText: "Next round (seconds)",
  });
  const roundDurationNote = page.getByText("The updated duration takes effect from the next round.");
  await page.clock.fastForward(refreshWindow);
  await expect(currentDurationFact).toContainText("60");
  await expect(nextDurationFact).toContainText("90");
  await expect(roundDurationNote).toBeVisible();

  rules = {
    ...rules,
    runtime: {
      ...rules.runtime,
      round: 9,
      round_time: 90,
    },
  };
  await page.clock.fastForward(refreshWindow);
  await expect(page.locator(".rules-fact").filter({
    hasText: "Round duration (seconds)",
  })).toContainText("90");
  await expect(currentDurationFact).toHaveCount(0);
  await expect(nextDurationFact).toHaveCount(0);
  await expect(roundDurationNote).toBeHidden();
  rules = {
    ...rules,
    config: {
      ...rules.config,
      game_hardness: 8,
      inflation: true,
    },
    scoring_examples: rules.scoring_examples.map((example) => {
      return {
        ...example,
        gain_fp: 70.7107,
        loss_fp: Math.min(example.victim_fp, 70.7107),
      };
    }),
  };
  await page.clock.fastForward(refreshWindow);
  await expect(page.getByText("gain = price", {
    exact: true,
  })).toBeVisible();
  await expect(page.getByText(/10 points without inflation or 70\.71 with inflation/)).toBeVisible();

  await page.getByRole("button", {
    name: "Русский",
    exact: true,
  }).click();
  await expect(page.getByRole("heading", {
    name: "Правила игры",
    exact: true,
  })).toBeVisible();
  await expect(page.getByRole("region", {
    name: "Лимиты API",
  }).getByText(/150 запросов\/с, всплеск до 60/)).toBeVisible();
  await expect(page.getByText("gain = price", {
    exact: true,
  })).toBeVisible();
  await expect(page.getByText(/10 очков без инфляции или 70,71 с инфляцией/)).toBeVisible();

  await page.setViewportSize({
    width: 390,
    height: 844,
  });
  await expect(page.getByRole("button", {
    name: "Русский",
    exact: true,
  })).toBeInViewport();
  expect(await page.evaluate(() => {
    return document.documentElement.scrollWidth <= window.innerWidth;
  })).toBe(true);
});

test("demo rules use the local game settings and fixture", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("forcad-language", "en");
  });
  await page.goto("/?demo=1");
  await page.getByRole("banner").getByRole("link", {
    name: "Rules",
    exact: true,
  }).click();

  await expect(page.getByRole("heading", {
    name: "Game rules",
    exact: true,
  })).toBeVisible();
  await expect(page.locator(".rules-fact").filter({
    hasText: "Game hardness",
  })).toContainText("10");
  await expect(page.locator(".rules-fact").filter({
    hasText: "Inflation",
  })).toContainText("Off");
  await expect(page.locator(".rules-fact").filter({
    hasText: "Volga mode",
  })).toContainText("Off");
  await expect(page.getByText(/10 points without inflation or 79\.06 with inflation/)).toBeVisible();
});

