import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearCredentials, credentialsPath, loadCredentials, saveProviderCredentials } from "../src/config.js";

const ENV_KEYS = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_OWNER",
  "NETLIFY_AUTH_TOKEN",
  "BUSTERXD_NETLIFY_TOKEN",
  "BUSTERXD_CONFIG_DIR",
];

async function sandbox(t: test.TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "busterxd-config-"));
  const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.BUSTERXD_CONFIG_DIR = dir;
  t.after(async () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test("saveProviderCredentials writes a private file that loadCredentials reads back", async (t) => {
  await sandbox(t);

  const path = await saveProviderCredentials("pages", { token: "tok", accountId: "acc" });
  assert.equal(path, credentialsPath());
  if (process.platform !== "win32") {
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  }

  const credentials = await loadCredentials();
  assert.deepEqual(credentials.pages, { token: "tok", accountId: "acc" });
  assert.equal(credentials.github, undefined);
});

test("saving a second provider keeps the first one", async (t) => {
  await sandbox(t);
  await saveProviderCredentials("pages", { token: "tok", accountId: "acc" });
  await saveProviderCredentials("github", { token: "gh", owner: "octo" });
  await saveProviderCredentials("netlify", { token: "nf" });

  const credentials = await loadCredentials();
  assert.deepEqual(credentials.pages, { token: "tok", accountId: "acc" });
  assert.deepEqual(credentials.github, { token: "gh", owner: "octo" });
  assert.deepEqual(credentials.netlify, { token: "nf" });
});

test("clearCredentials removes one provider and keeps the other", async (t) => {
  await sandbox(t);
  await saveProviderCredentials("pages", { token: "tok", accountId: "acc" });
  await saveProviderCredentials("github", { token: "gh", owner: "octo" });
  await saveProviderCredentials("netlify", { token: "nf" });

  await clearCredentials("pages");
  const credentials = await loadCredentials();
  assert.equal(credentials.pages, undefined);
  assert.deepEqual(credentials.github, { token: "gh", owner: "octo" });
  assert.deepEqual(credentials.netlify, { token: "nf" });

  await clearCredentials();
  assert.deepEqual(await loadCredentials(), { pages: undefined, github: undefined, netlify: undefined });
});

test("legacy flat credentials files are migrated on read", async (t) => {
  await sandbox(t);
  await writeFile(credentialsPath(), JSON.stringify({ token: "old", accountId: "old-acc" }));

  assert.deepEqual((await loadCredentials()).pages, { token: "old", accountId: "old-acc" });
});

test("environment credentials take precedence over the file", async (t) => {
  await sandbox(t);
  await saveProviderCredentials("pages", { token: "file-token", accountId: "file-acc" });
  await saveProviderCredentials("github", { token: "file-gh", owner: "file-owner" });
  await saveProviderCredentials("netlify", { token: "file-nf" });
  process.env.CLOUDFLARE_API_TOKEN = "env-token";
  process.env.CLOUDFLARE_ACCOUNT_ID = "env-acc";
  process.env.GITHUB_TOKEN = "env-gh";
  process.env.GITHUB_OWNER = "env-owner";
  process.env.NETLIFY_AUTH_TOKEN = "env-nf";

  const credentials = await loadCredentials();
  assert.deepEqual(credentials.pages, { token: "env-token", accountId: "env-acc" });
  assert.deepEqual(credentials.github, { token: "env-gh", owner: "env-owner" });
  assert.deepEqual(credentials.netlify, { token: "env-nf" });
});

test("loadCredentials returns nothing when no credentials exist", async (t) => {
  await sandbox(t);
  assert.deepEqual(await loadCredentials(), { pages: undefined, github: undefined, netlify: undefined });
  assert.equal(await readFile(credentialsPath(), "utf8").catch(() => null), null);
});

test("a Netlify token alone configures netlify", async (t) => {
  await sandbox(t);
  process.env.NETLIFY_AUTH_TOKEN = "env-nf";

  const credentials = await loadCredentials();

  assert.deepEqual(credentials.netlify, { token: "env-nf" });
});

test("BUSTERXD_NETLIFY_TOKEN wins over NETLIFY_AUTH_TOKEN", async (t) => {
  await sandbox(t);
  process.env.NETLIFY_AUTH_TOKEN = "fallback";
  process.env.BUSTERXD_NETLIFY_TOKEN = "preferred";

  const credentials = await loadCredentials();

  assert.deepEqual(credentials.netlify, { token: "preferred" });
});

test("a Cloudflare token alone configures pages", async (t) => {
  await sandbox(t);
  process.env.CLOUDFLARE_API_TOKEN = "env-token";

  const credentials = await loadCredentials();

  assert.equal(credentials.pages?.token, "env-token");
  assert.equal(credentials.pages?.accountId, undefined);
});
