import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { serviceClipKey } from "../src/features/view-team-scoreboard/lib/serviceClips.ts";

test("every competition service and status selects a packaged video and poster", () => {
  const keys = new Set<string>();
  for (const name of ["ID", "Rescue", "Skills", "Storm", "Health"]) {
    const prefix = name.toLowerCase();
    const degraded = prefix === "rescue" ? "corrupt" : "mumble";
    for (const [status, suffix] of [
      ["UP", "ok"], ["CORRUPT", degraded], ["MUMBLE", degraded], ["DOWN", "down"],
    ] as const) {
      const key = prefix + "_" + suffix;
      for (const alias of [name, "Zenit " + name, "ZENIT-" + prefix, " zenit_" + name, "Zenit" + name]) {
        assert.equal(serviceClipKey(alias, status), key);
      }
      keys.add(key);
      for (const ext of ["mp4", "webp"]) {
        assert.ok(existsSync(new URL(`../src/features/view-team-scoreboard/media/${key}.${ext}`, import.meta.url)));
      }
    }
    assert.equal(serviceClipKey(name, "CHECK_FAILED"), null);
    assert.equal(serviceClipKey(name, "UNKNOWN"), null);
  }
  assert.equal(keys.size, 15);
});

test("no positional or partial name matching for live tasks", () => {
  for (const name of ["Vault", "Mail", "Healthcheck", "Grid", "storm-dev", "Unknown", ""]) {
    assert.equal(serviceClipKey(name, "UP"), null);
  }
  assert.equal(serviceClipKey("Vault", "UP", true), "id_ok");
  assert.equal(serviceClipKey("Mail", "DOWN", true), "health_down");
});
