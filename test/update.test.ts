import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cachedLatest, compareVersions, refresh } from "../src/update.js";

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
  assert.ok(compareVersions("1.2.1", "1.2.0") > 0);
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.equal(compareVersions("1.2.0", "1.2.0"), 0);
  assert.ok(compareVersions("1.0.0", "2.0.0") < 0);
});

test("update: without a cache nothing is known", async (t) => {
  assert.deepEqual(cachedLatest({ dir: await dir(t) }), { known: false, latest: null });
});

test("update: refresh writes a cache the notice can read", async (t) => {
  const path = await dir(t);

  assert.equal(await refresh({ dir: path, fetchImpl: registry("1.2.1", { calls: 0 }) }), "1.2.1");
  assert.deepEqual(cachedLatest({ dir: path }), { known: true, latest: "1.2.1" });
});

test("update: a failed check is cached so it is not retried all day", async (t) => {
  const path = await dir(t);
  const failing = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;

  assert.equal(await refresh({ dir: path, fetchImpl: failing }), null);
  assert.deepEqual(cachedLatest({ dir: path }), { known: true, latest: null });
});

test("update: a stale cache is ignored", async (t) => {
  const path = await dir(t);
  await refresh({ dir: path, fetchImpl: registry("1.2.1", { calls: 0 }), now: 1_000_000 });

  assert.deepEqual(cachedLatest({ dir: path, now: 1_000_000 + 25 * 60 * 60 * 1000 }), { known: false, latest: null });
});
