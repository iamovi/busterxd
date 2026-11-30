import assert from "node:assert/strict";
import test from "node:test";
import { describeNetworkError, fetchWithRetry } from "../src/http.js";

function stub(t: test.TestContext, behaviours: Array<() => Response>): { calls: number } {
  const counter = { calls: 0 };
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    counter.calls += 1;
    const next = behaviours.shift();
    if (!next) throw new Error("unexpected extra request");
    return next();
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  return counter;
}

function ok(): Response {
  return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
}

function boom(): Response {
  throw new TypeError("fetch failed");
}

test("http: retries a dropped connection and succeeds", async (t) => {
  const counter = stub(t, [boom, boom, ok]);

  const response = await fetchWithRetry("https://example.test", {});

  assert.equal(response.status, 200);
  assert.equal(counter.calls, 3);
});

test("http: gives up after the last attempt", async (t) => {
  const counter = stub(t, [boom, boom, boom]);

  await assert.rejects(() => fetchWithRetry("https://example.test", {}), /fetch failed/);
  assert.equal(counter.calls, 3);
});

test("http: a destructive call is not retried", async (t) => {
  const counter = stub(t, [boom]);

  await assert.rejects(() => fetchWithRetry("https://example.test", {}, { retry: false }), /fetch failed/);
  assert.equal(counter.calls, 1);
});

test("http: network failures explain themselves", () => {
  const error = new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });

  assert.equal(describeNetworkError(error), "read ECONNRESET (ECONNRESET)");
  assert.equal(describeNetworkError(new Error("something else")), null);
  assert.equal(describeNetworkError("nope"), null);
});
