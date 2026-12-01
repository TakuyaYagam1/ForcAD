import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";
import { ESLint } from "eslint";

const frontendRoot = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({
  cwd: frontendRoot,
  fix: true,
});

async function format(source: string, filePath: string) {
  const results = await eslint.lintText(source, {
    filePath: path.resolve(frontendRoot, filePath),
  });
  assert.equal(results.length, 1);
  const result = results[0];
  assert.ok(result);
  assert.equal(result.errorCount, 0, JSON.stringify(result.messages));
  return result.output ?? source;
}

test("ESLint pads handwritten frontend code without changing generated clients", async () => {
  const manageGameSource = [
    "export function ManageGame() {",
    "  const value = 0;",
    "  const handleClick = () => {",
    "    const nextValue = value + 1;",
    "    const message = String(nextValue);",
    "    if (!message) {",
    "      return;",
    "    }",
    "    try {",
    "      console.log(message);",
    "    } catch {",
    "      console.error('Cannot log the value');",
    "    }",
    "  };",
    "  return <button onClick={handleClick}>{value}</button>;",
    "}",
    "/** Displays the current status. */",
    "export function ManageGameStatus() {",
    "  return null;",
    "}",
  ].join("\n");
  const componentPath = "src/widgets/scoreboard/ui/scoreboard.tsx";
  const formatted = await format(manageGameSource, componentPath);

  assert.ok(formatted.includes("    }\n\n    try {"));
  assert.ok(formatted.includes("}\n\n/** Displays the current status. */\nexport function ManageGameStatus() {"));
  assert.ok(formatted.includes([
    "    const nextValue = value + 1;",
    "    const message = String(nextValue);",
    "    if (!message) {",
  ].join("\n")));
  assert.equal(await format(formatted, componentPath), formatted);

  const compactTypeScriptSource = [
    "export function getLabel(value: string) {",
    "  if (!value) {",
    "    return 'unknown';",
    "  }",
    "  return value;",
    "}",
    "export function getStatus(value: string) {",
    "  return value;",
    "}",
  ].join("\n");
  const typeScriptPath = "src/shared/lib/status.ts";
  const typeScriptFormatted = await format(compactTypeScriptSource, typeScriptPath);

  assert.ok(typeScriptFormatted.includes("  }\n\n  return value;"));
  assert.ok(typeScriptFormatted.includes("}\n\nexport function getStatus"));
  assert.equal(await format(typeScriptFormatted, typeScriptPath), typeScriptFormatted);

  const scriptPath = "scripts/status.mjs";
  const scriptSource = compactTypeScriptSource.replaceAll("value: string", "value");
  assert.equal(await format(scriptSource, scriptPath), typeScriptFormatted.replaceAll("value: string", "value"));

  assert.equal(
    await format(compactTypeScriptSource, "src/shared/api/generated/endpoints/client/client.ts"),
    compactTypeScriptSource,
  );
});

test("handwritten selectors can keep either arrow body", async () => {
  const source = [
    "export const trimmed = (value: string) => value.trim();",
    "",
    "export const length = (value: string) => {",
    "  return value.length;",
    "};",
  ].join("\n");
  assert.equal(await format(source, "src/entities/team/model/selectors.ts"), source);
});

test("ESLint pads statement boundaries without rewriting TypeScript literals", async () => {
  const blocks = [
    "import assert from 'node:assert/strict';\nimport path from 'node:path';",
    [
      "const value: Message = `first\n\n\n${path.sep}`;",
      "type Message = `first\n\n\n${string}`;",
      "switch (value.length) {",
      "  case 0:",
      "    throw new Error('empty');",
      "}",
    ].join("\n"),
    "assert.ok(value);",
    [
      "try {",
      "  assert.ok(path.isAbsolute(value));",
      "} finally {",
      "  console.log(value);",
      "}",
    ].join("\n"),
    "console.log(value.length);",
  ];
  const source = blocks.join("\n");
  const expected = blocks.join("\n\n");
  const filePath = "src/shared/lib/status.ts";
  const formatted = await format(source, filePath);

  assert.equal(formatted, expected);
  assert.equal(await format(formatted, filePath), formatted);
  assert.equal(
    await format(source, "src/shared/api/generated/endpoints/client/client.ts"),
    source,
  );
});
