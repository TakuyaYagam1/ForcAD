import assert from "node:assert/strict";
import test from "node:test";
import {
  renderServiceVizFrame,
  resolveVizStatus,
} from "../src/features/view-team-scoreboard/lib/serviceVizRenderer.ts";

test("the service visualization distinguishes missing and unsupported statuses from UP", () => {
  for (const status of [undefined, null, -1, 999]) {
    assert.equal(resolveVizStatus(status).key, "UNKNOWN");
    assert.equal(resolveVizStatus(status).label, "NO STATUS");
    assert.notEqual(resolveVizStatus(status).bg, resolveVizStatus(101).bg);
  }

  assert.equal(resolveVizStatus(101).key, "UP");
  assert.equal(resolveVizStatus(110).key, "CHECK_FAILED");
  assert.equal(resolveVizStatus(110).label, "CHECKER FAILED");
});

test("the monitor renders the current API service name beyond the built-in mesh count", () => {
  const labels: string[] = [];
  const canvas = new Proxy({
    fillText: (text: string) => {
      labels.push(text);
    },
    measureText: (text: string) => ({
      width: text.length * 8
    }),
    createLinearGradient: () => ({
      addColorStop() {}
    }),
    createRadialGradient: () => ({
      addColorStop() {}
    }),
  }, {
    get(target, key) {
      return Reflect.get(target, key) ?? (() => undefined);
    },
  }) as unknown as CanvasRenderingContext2D;
  const displayName = "証明書 · Certificate service";
  renderServiceVizFrame(canvas, 736, 414, displayName, 19, undefined, 0);
  renderServiceVizFrame(canvas, 736, 414, "Renamed service", 19, 101, 0);

  assert.deepEqual(labels, [displayName, "Renamed service"]);
});
