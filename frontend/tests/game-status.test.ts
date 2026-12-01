import assert from "node:assert/strict";
import test from "node:test";
import { getLanguage, resources, setLanguage } from "../src/shared/i18n/index.ts";
import { LANGUAGES } from "../src/shared/i18n/locale.ts";
import { gameStatusLabel } from "../src/shared/lib/gameStatus.ts";

test("each game phase has a distinct label in the selected language", async () => {
  const phases = ["waiting", "running", "paused", "finished", "unknown"] as const;
  const previousLanguage = getLanguage();

  try {
    for (const language of LANGUAGES) {
      await setLanguage(language);
      const labels = phases.map(gameStatusLabel);
      const translations = resources[language].common.gameStatus;

      assert.deepEqual(labels, phases.map((phase) => translations[phase]), language);
      assert.equal(new Set(labels).size, phases.length, language);
    }
  } finally {
    await setLanguage(previousLanguage);
  }
});
