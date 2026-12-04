import assert from "node:assert/strict";
import test from "node:test";
import { i18n, getLanguage, getLocale, resources, setLanguage } from "../src/shared/i18n/index.ts";
import { resolveLanguage } from "../src/shared/i18n/locale.ts";
import { formatScore } from "../src/shared/lib/formatScore.ts";
import { gameStatusLabel } from "../src/shared/lib/gameStatus.ts";
import { SCOREBOARD_STATUSES, STATUS_META_BY_CODE } from "../src/shared/config/statuses.ts";
import { formatTeamValidationIssue } from "../src/shared/lib/adminValidation.ts";

function entries(value: object, path = ""): Array<[string, string]> {
  return Object.entries(value).flatMap(([key, child]) => {
    const name = path ? `${path}.${key}` : key;
    return typeof child === "string" ? [[name, child]] : entries(child, name);
  });
}

test("All English translation namespaces contain non-empty strings", () => {
  for (const namespace of ["common", "public", "admin", "shell"] as const) {
    const en = entries(resources.en[namespace]);
    assert.ok(en.length > 0, `${namespace} should not be empty`);
    for (const [key, text] of en) {
      assert.ok(text.trim(), `${namespace}:${key} is empty`);
    }
  }
});

test("Interface is English-only regardless of saved preference", async () => {
  assert.equal(resolveLanguage(null), "en");
  assert.equal(resolveLanguage("de"), "en");
  assert.equal(resolveLanguage("ru"), "en");
  assert.equal(getLanguage(), "en");
  const status = STATUS_META_BY_CODE[101];

  await setLanguage("en");
  assert.equal(getLanguage(), "en");
  assert.equal(getLocale(), "en-US");
  assert.equal(formatScore(1234.5), "1,234.5");
  assert.equal(gameStatusLabel("paused"), "Game paused");
  assert.deepEqual(
    SCOREBOARD_STATUSES.map(({ label }) => {
      return label;
    }),
    ["UP", "CORRUPT", "MUMBLE", "DOWN", "CHECK FAILED"],
  );
  assert.equal(status.description, "Service is operating normally (UP)");
  assert.equal(
    formatTeamValidationIssue({
      kind: "ip",
    }),
    "Enter a valid IPv4 or IPv6 address.",
  );
  assert.equal(
    i18n.t("public:scoreboard.teamCount", {
      count: 2,
      formattedCount: "2",
    }),
    "2 teams",
  );
});
