import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { countryNames, resolveTeamFlagInfo } from "../src/shared/lib/teamCountry.ts";

test("renaming a public country entry selects the new flag without changing any source mapping", () => {
  assert.ok(countryNames.includes("Kenya"));
  assert.deepEqual(resolveTeamFlagInfo({
    name: "Japan"
  }, true), {
    url: "/brand/flags/jp.svg"
  });
  assert.deepEqual(resolveTeamFlagInfo({
    name: "Kenya"
  }, true), {
    url: "/brand/flags/ke.svg"
  });
  assert.ok(existsSync(new URL("../../public/brand/flags/ke.svg", import.meta.url)));
  assert.equal(resolveTeamFlagInfo({
    name: "Arbitrary [US] Computer Club"
  }, true), null);
  assert.equal(resolveTeamFlagInfo({
    name: "Japan"
  }, false), null);
});

test("a native local flag override takes precedence over the country name", () => {
  assert.deepEqual(resolveTeamFlagInfo({
    name: "Japan",
    logo_path: "/team-logos/delegation.svg"
  }, true), {
    url: "/team-logos/delegation.svg"
  });
  assert.equal(resolveTeamFlagInfo({
    name: "Team",
    logo_path: "//external.example/flag.svg"
  }, true), null);
  assert.equal(resolveTeamFlagInfo({
    name: "Team",
    logo_path: "/brand/flags/zz.svg"
  }, true), null);
  assert.deepEqual(resolveTeamFlagInfo({
    name: "Team",
    logo_path: "/brand/flags/br.svg"
  }, false), {
    url: "/brand/flags/br.svg"
  });
});

test("explicit logos are kept across country detection and backup restores", () => {
  assert.deepEqual(resolveTeamFlagInfo({
    name: "Japan",
    logo_path: "/api/v1/client/team-logos/_delegation%20flag.svg",
  }, true), {
    url: "/api/v1/client/team-logos/_delegation%20flag.svg"
  });
  assert.equal(resolveTeamFlagInfo({
    name: "Japan",
    logo_path: "https://example.test/team.svg"
  }, true), null);
  assert.equal(resolveTeamFlagInfo({
    name: "Japan",
    logo_path: "/team-logos/a%2Fb.svg"
  }, true), null);
  assert.deepEqual(resolveTeamFlagInfo({
    name: "Hong Kong"
  }, true), {
    url: "/brand/flags/hk.svg"
  });
  assert.deepEqual(resolveTeamFlagInfo({
    name: "Hong Kong SAR China"
  }, true), {
    url: "/brand/flags/hk.svg"
  });
});

test("all 20 GCC participating countries and UAE aliases resolve to bundled flag assets", () => {
  const expected: readonly [string, string][] = [
    ["Bahrain", "bh"],
    ["Belarus", "by"],
    ["Brazil", "br"],
    ["China", "cn"],
    ["Ecuador", "ec"],
    ["Egypt", "eg"],
    ["Jordan", "jo"],
    ["Kazakhstan", "kz"],
    ["Kyrgyzstan", "kg"],
    ["Mauritania", "mr"],
    ["Mexico", "mx"],
    ["Morocco", "ma"],
    ["Oman", "om"],
    ["Russia", "ru"],
    ["Saudi Arabia", "sa"],
    ["South Africa", "za"],
    ["South Korea", "kr"],
    ["Tunisia", "tn"],
    ["United Arab Emirates", "ae"],
    ["United Arab Emirates (UAE)", "ae"],
    ["UAE", "ae"],
    ["Uzbekistan", "uz"],
  ];

  for (const [name, code] of expected) {
    assert.deepEqual(resolveTeamFlagInfo({
      name
    }, true), {
      url: `/brand/flags/${code}.svg`
    }, `Expected ${name} to resolve to ${code}.svg`);
    assert.ok(
      existsSync(new URL(`../../public/brand/flags/${code}.svg`, import.meta.url)),
      `Expected public/brand/flags/${code}.svg to exist`,
    );
  }
});
