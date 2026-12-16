import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { API_KEY_ENV_VARS, PLUGIN_ID, PROVIDER_ID, VERSION } from "../src/constants.js";

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

test("the version and ids are the same everywhere", () => {
  const pkg = read("package.json");
  const manifest = read("openclaw.plugin.json");
  assert.equal(VERSION, pkg.version);
  assert.equal(manifest.id, PLUGIN_ID);
  assert.deepEqual(manifest.contracts.webSearchProviders, [PROVIDER_ID]);
  assert.deepEqual(manifest.contracts.webFetchProviders, [PROVIDER_ID]);
  assert.deepEqual(manifest.setup.providers[0].envVars, API_KEY_ENV_VARS);
  assert.match(readFileSync("CHANGELOG.md", "utf8"), new RegExp(`^## ${VERSION.replaceAll(".", "\\.")}\\b`, "m"));
});

test("recommended prompts fit ClawHub's limits", () => {
  const prompts: string[] = read("openclaw.plugin.json").recommendedPrompts;
  assert.ok(prompts.length <= 3 && prompts.every((prompt) => prompt.length <= 128));
});
