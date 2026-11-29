import assert from "node:assert/strict";
import test from "node:test";
import { githubDeviceLogin, pollForToken, requestDeviceCode } from "../src/login.js";

interface Call {
  url: string;
  body: Record<string, string>;
}

function stubFetch(t: test.TestContext, responses: Array<() => Response>): Call[] {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), body: JSON.parse(String(init.body ?? "{}")) as Record<string, string> });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected request: ${String(input)}`);
    return next();
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("login: requests a device code and normalises the response", async (t) => {
  const calls = stubFetch(t, [
    () =>
      json({
        device_code: "dev-1",
        user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device",
        expires_in: 900,
        interval: 5,
      }),
  ]);

  const code = await requestDeviceCode("client-1", "repo");

  assert.deepEqual(code, {
    deviceCode: "dev-1",
    userCode: "ABCD-1234",
    verificationUri: "https://github.com/login/device",
    expiresIn: 900,
    interval: 5,
  });
  assert.equal(calls[0]!.url, "https://github.com/login/device/code");
  assert.equal(calls[0]!.body.client_id, "client-1");
  assert.equal(calls[0]!.body.scope, "repo");
});

test("login: polls through pending responses until the token arrives", async (t) => {
  const calls = stubFetch(t, [
    () => json({ error: "authorization_pending" }),
    () => json({ error: "authorization_pending" }),
    () => json({ access_token: "gho_token" }),
  ]);

  const token = await pollForToken("client-1", "dev-1", { interval: 1, expiresIn: 60, sleep: async () => {} });

  assert.equal(token, "gho_token");
  assert.equal(calls.length, 3);
  assert.equal(calls[2]!.body.grant_type, "urn:ietf:params:oauth:grant-type:device_code");
  assert.equal(calls[2]!.body.device_code, "dev-1");
});

test("login: a denial surfaces the reason instead of looping", async (t) => {
  stubFetch(t, [() => json({ error: "access_denied", error_description: "The user denied the request" })]);

  await assert.rejects(
    () => pollForToken("client-1", "dev-1", { interval: 1, expiresIn: 60, sleep: async () => {} }),
    /The user denied the request/,
  );
});

test("login: browser sign-in prints the code before polling", async (t) => {
  stubFetch(t, [
    () => json({ device_code: "dev-2", user_code: "WXYZ-9876", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 1 }),
    () => json({ access_token: "gho_second" }),
  ]);
  const lines: string[] = [];

  const token = await githubDeviceLogin("client-1", { log: (line) => lines.push(line), sleep: async () => {} });

  assert.equal(token, "gho_second");
  assert.match(lines[0]!, /https:\/\/github\.com\/login\/device/);
  assert.match(lines[0]!, /WXYZ-9876/);
});
