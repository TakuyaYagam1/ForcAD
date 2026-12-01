import assert from "node:assert/strict";
import test from "node:test";
import { AxiosError } from "axios";
import { isStaleVersionError } from "../src/shared/lib/apiError.ts";

function axiosError(status: number, data: unknown) {
  return Object.assign(new AxiosError("request failed"), {
    response: {
      status,
      data,
    },
  });
}

test("only an explicit stale-version 409 is classified as a stale edit", () => {
  assert.equal(isStaleVersionError(axiosError(409, {
    error: "A newer version exists",
    code: "stale_version",
  })), true);
  assert.equal(isStaleVersionError(axiosError(409, {
    error: "Duplicate team name",
  })), false);
  assert.equal(isStaleVersionError(axiosError(409, {
    code: "another_conflict",
  })), false);
  assert.equal(isStaleVersionError(axiosError(500, {
    code: "stale_version",
  })), false);
  assert.equal(isStaleVersionError({
    response: {
      status: 409,
      data: {
        code: "stale_version"
      },
    },
  }), false);
});
