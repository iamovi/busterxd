import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkForUpdate, compareVersions } from "../src/update.js";

async function dir(t: test.TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "busterxd-update-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function registry(version: string, counter: { calls: number }): typeof fetch {
  return (async () => {
    counter.calls += 1;
    return new Response(JSON.stringify({ version }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

test("update: compares versions numerically", () => {
  assert.ok(compareVersions("1.1.2", "1.1.1") > 0);
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.ok(compareVersions("1.1.1", "1.1.1") === 0);
  assert.ok(compareVersions("1.0.0", "2.0.0") < 0);
});

test("update: reports a newer version and caches it", async (t) => {
  const path = await dir(t);
  const counter = { calls: 0 };

  const latest = await checkForUpdate({ current: "1.1.1", dir: path, fetchImpl: registry("1.2.0", counter) });

  assert.equal(latest, "1.2.0");
  const cache = JSON.parse(await readFile(join(path, "update.json"), "utf8"));
  assert.equal(cache.latest, "1.2.0");
  assert.equal(counter.calls, 1);
});

test("update: a fresh cache avoids the network", async (t) => {
  const path = await dir(t);
  const counter = { calls: 0 };
  await checkForUpdate({ current: "1.1.1", dir: path, fetchImpl: registry("1.2.0", counter), now: 1_000_000 });

  const latest = await checkForUpdate({
    current: "1.1.1",
    dir: path,
    fetchImpl: registry("9.9.9", counter),
    now: 1_000_000 + 60_000,
  });

  assert.equal(latest, "1.2.0");
  assert.equal(counter.calls, 1);
});

test("update: stays quiet when the install is current", async (t) => {
  const path = await dir(t);

  const latest = await checkForUpdate({ current: "1.2.0", dir: path, fetchImpl: registry("1.2.0", { calls: 0 }) });

  assert.equal(latest, null);
});

test("update: a registry failure is not an error", async (t) => {
  const path = await dir(t);
  const failing = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;

  assert.equal(await checkForUpdate({ current: "1.1.1", dir: path, fetchImpl: failing }), null);
});
