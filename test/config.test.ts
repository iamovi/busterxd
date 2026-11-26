import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearCredentials, credentialsPath, loadCredentials, saveCredentials } from "../src/config.js";

async function withConfigDir(t: test.TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "busterxd-config-"));
  const previous = process.env.BUSTERXD_CONFIG_DIR;
  process.env.BUSTERXD_CONFIG_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.BUSTERXD_CONFIG_DIR;
    else process.env.BUSTERXD_CONFIG_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function clearEnv(t: test.TestContext): void {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  t.after(() => {
    if (token !== undefined) process.env.CLOUDFLARE_API_TOKEN = token;
    if (account !== undefined) process.env.CLOUDFLARE_ACCOUNT_ID = account;
  });
}

test("saveCredentials writes a private file that loadCredentials reads back", async (t) => {
  await withConfigDir(t);
  clearEnv(t);

  const path = await saveCredentials({ token: "tok", accountId: "acc" });
  assert.equal(path, credentialsPath());

  const mode = (await stat(path)).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { token: "tok", accountId: "acc" });
  assert.deepEqual(await loadCredentials(), { token: "tok", accountId: "acc" });
});

test("clearCredentials removes the saved file", async (t) => {
  await withConfigDir(t);
  clearEnv(t);
  await saveCredentials({ token: "tok", accountId: "acc" });
  await clearCredentials();
  assert.equal(await loadCredentials(), null);
});

test("environment credentials take precedence over the saved file", async (t) => {
  await withConfigDir(t);
  await saveCredentials({ token: "file-token", accountId: "file-account" });
  process.env.CLOUDFLARE_API_TOKEN = "env-token";
  process.env.CLOUDFLARE_ACCOUNT_ID = "env-account";
  t.after(() => {
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
  });

  assert.deepEqual(await loadCredentials(), { token: "env-token", accountId: "env-account" });
});

test("loadCredentials returns null when nothing is configured", async (t) => {
  await withConfigDir(t);
  clearEnv(t);
  assert.equal(await loadCredentials(), null);
});
