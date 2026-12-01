import assert from "node:assert/strict";
import test from "node:test";
import { getCombinedSlaPercent, getSlaPercent } from "../src/shared/lib/sla.ts";

test("zero observations have full SLA while absent and malformed inputs stay unknown", () => {
  assert.equal(getSlaPercent(0, 0), 100);
  assert.equal(getSlaPercent(1, 1), 100);
  assert.equal(getSlaPercent(1, 0), 0);
  assert.equal(getSlaPercent(Number.NaN, 0), null);
  assert.equal(getSlaPercent(0, Number.NaN), null);
  assert.equal(getSlaPercent(0, 1), null);

  assert.equal(getCombinedSlaPercent([]), null);
  assert.equal(getCombinedSlaPercent([{
    checks: 0,
    checksPassed: 0
  }]), 100);
  assert.equal(getCombinedSlaPercent([{
    checks: Number.NaN,
    checksPassed: 0
  }]), null);
});

test("combined SLA is weighted by the number of checks", () => {
  assert.equal(
    getCombinedSlaPercent([
      {
        checks: 10,
        checksPassed: 9
      },
      {
        checks: 1,
        checksPassed: 0
      },
    ]),
    900 / 11,
  );
});

test("zero-observation service cells do not dilute measured SLA", () => {
  assert.equal(
    getCombinedSlaPercent([
      {
        checks: 0,
        checksPassed: 0
      },
      {
        checks: 4,
        checksPassed: 3
      },
    ]),
    75,
  );
});

test("passed checks are clamped to valid counts", () => {
  assert.equal(getSlaPercent(4, 9), 100);
  assert.equal(getSlaPercent(4, -2), 0);
});
