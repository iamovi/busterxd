import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inferProjectName, slugify } from "../src/naming.js";

test("slugify normalizes names", () => {
  assert.equal(slugify("My Site!"), "my-site");
  assert.equal(slugify("@scope/pkg"), "pkg");
  assert.equal(slugify("---"), "site");
  assert.equal(slugify(""), "site");
  assert.equal(slugify("UPPER_case.name"), "upper-case-name");
});

test("slugify caps the length and never ends with a hyphen", () => {
  const slug = slugify(`${"a".repeat(57)} b`);
  assert.ok(slug.length <= 58);
  assert.equal(slug.endsWith("-"), false);
});

test("inferProjectName prefers package.json over the folder name", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "busterxd-name-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "@me/Cool Site" }));

  assert.equal(await inferProjectName(root), "cool-site");
});

test("inferProjectName falls back to the folder name", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "busterxd-name-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const name = await inferProjectName(root);
  assert.match(name, /^busterxd-name-/);
});
