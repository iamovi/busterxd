import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectFiles, createIgnore } from "../src/files.js";
import { PagesClient, PagesProvider } from "../src/providers/pages.js";

interface Call {
  url: string;
  method: string;
  init: RequestInit;
}

const API = "https://api.test";

function json(result: unknown, status = 200): Response {
  const body = { success: status < 400, result, errors: status < 400 ? [] : [{ code: 9999, message: "denied" }] };
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installFetch(t: test.TestContext, handler: (call: Call) => Response | undefined): Call[] {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), method: init.method ?? "GET", init };
    calls.push(call);
    const response = handler(call);
    if (!response) throw new Error(`unexpected request: ${call.method} ${call.url}`);
    return response;
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

async function site(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "busterxd-site-"));
  await writeFile(join(root, "index.html"), "<h1>hi</h1>");
  await writeFile(join(root, "style.css"), "body{}");
  return root;
}

test("pages: uploads only missing assets, then publishes a manifest", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = await collectFiles(root, createIgnore([]));
  const index = files.find((file) => file.path === "index.html");
  const style = files.find((file) => file.path === "style.css");
  assert.ok(index);
  assert.ok(style);

  let uploaded: unknown;
  let manifest: Record<string, string> | undefined;

  const calls = installFetch(t, (call) => {
    if (call.method === "GET" && call.url.endsWith("/pages/projects/my-site")) return json({}, 404);
    if (call.method === "POST" && call.url.endsWith("/pages/projects")) return json({ name: "my-site", subdomain: "my-site.pages.dev" });
    if (call.url.endsWith("/upload-token")) return json({ jwt: "jwt-1" });
    if (call.url.endsWith("/pages/assets/check-missing")) return json([index.hash]);
    if (call.url.endsWith("/pages/assets/upload")) {
      uploaded = JSON.parse(String(call.init.body));
      return json({});
    }
    if (call.url.endsWith("/pages/assets/upsert-hashes")) return json({});
    if (call.method === "POST" && call.url.endsWith("/deployments")) {
      manifest = JSON.parse(String((call.init.body as FormData).get("manifest")));
      return json({ id: "dep-1", url: "https://my-site.pages.dev", environment: "production" });
    }
    return undefined;
  });

  const result = await new PagesProvider("api-token", "acc", API).publish({
    dir: root,
    site: "my-site",
    branch: "main",
    dryRun: false,
  });

  assert.equal(result.url, "https://my-site.pages.dev");
  assert.equal(result.deploymentId, "dep-1");
  assert.equal(result.uploaded, 1);
  assert.equal(result.cached, 1);
  assert.equal(result.dryRun, false);
  assert.deepEqual(uploaded, [
    {
      key: index.hash,
      value: Buffer.from("<h1>hi</h1>").toString("base64"),
      metadata: { contentType: "text/html; charset=utf-8" },
      base64: true,
    },
  ]);
  assert.deepEqual(manifest, { "/index.html": index.hash, "/style.css": style.hash });

  const auth = (url: string) => {
    const call = calls.find((item) => item.url.endsWith(url));
    assert.ok(call, `missing call to ${url}`);
    return new Headers(call.init.headers).get("Authorization");
  };
  assert.equal(auth("/pages/projects"), "Bearer api-token");
  assert.equal(auth("/pages/assets/check-missing"), "Bearer jwt-1");
  assert.equal(auth("/pages/assets/upload"), "Bearer jwt-1");
});

test("pages: skips the upload call when every asset is already cached", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  let uploads = 0;
  installFetch(t, (call) => {
    if (call.method === "GET" && call.url.endsWith("/pages/projects/cached")) return json({ name: "cached" });
    if (call.url.endsWith("/upload-token")) return json({ jwt: "jwt-1" });
    if (call.url.endsWith("/pages/assets/check-missing")) return json([]);
    if (call.url.endsWith("/pages/assets/upload")) {
      uploads++;
      return json({});
    }
    if (call.url.endsWith("/pages/assets/upsert-hashes")) return json({});
    if (call.method === "POST" && call.url.endsWith("/deployments")) return json({ id: "dep-2", url: "https://cached.pages.dev" });
    return undefined;
  });

  const result = await new PagesProvider("api-token", "acc", API).publish({
    dir: root,
    site: "cached",
    branch: "main",
    dryRun: false,
  });

  assert.equal(uploads, 0);
  assert.equal(result.uploaded, 0);
  assert.equal(result.cached, 2);
});

test("pages: dry run reports the diff without writing anything", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  const calls = installFetch(t, (call) => {
    if (call.method === "GET" && call.url.endsWith("/pages/projects/preview")) {
      return json({ name: "preview", subdomain: "preview.pages.dev" });
    }
    if (call.url.endsWith("/upload-token")) return json({ jwt: "jwt-1" });
    if (call.url.endsWith("/pages/assets/check-missing")) return json(["only-one"]);
    return undefined;
  });

  const result = await new PagesProvider("api-token", "acc", API).publish({
    dir: root,
    site: "preview",
    branch: "main",
    dryRun: true,
  });

  assert.equal(result.dryRun, true);
  assert.equal(result.url, "https://preview.pages.dev");
  assert.equal(result.files, 2);
  assert.equal(result.uploaded, 1);
  assert.equal(result.cached, 1);
  assert.equal(calls.some((call) => call.method !== "GET" && !call.url.endsWith("/check-missing")), false);
});

test("pages: API failures surface the Cloudflare error message", async (t) => {
  installFetch(t, (call) => {
    if (call.url.endsWith("/pages/projects")) return json({}, 403);
    return undefined;
  });

  await assert.rejects(
    new PagesProvider("api-token", "acc", API).listSites(),
    (error: unknown) => error instanceof Error && /denied/.test(error.message),
  );
});

test("pages: lists accounts so the account id can be detected", async (t) => {
  const calls = installFetch(t, (call) => {
    if (call.url === `${API}/accounts?per_page=50`) return json([{ id: "acc-1", name: "Personal" }]);
    return undefined;
  });

  const accounts = await new PagesClient("tok", undefined, API).accounts();

  assert.deepEqual(accounts, [{ id: "acc-1", name: "Personal" }]);
  assert.equal(calls.length, 1);
  assert.equal(new Headers(calls[0]!.init.headers).get("Authorization"), "Bearer tok");
});

test("pages: refuses account scoped calls until an account id is known", async (t) => {
  installFetch(t, () => undefined);

  await assert.rejects(() => new PagesClient("tok", undefined, API).listProjects(), /Missing Cloudflare account ID/);
});

test("pages: reports the subdomain Cloudflare assigned when the name is taken", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  installFetch(t, (call) => {
    if (call.method === "GET" && call.url.endsWith("/pages/projects/corte")) return json({}, 404);
    if (call.method === "POST" && call.url.endsWith("/pages/projects")) {
      return json({ name: "corte", subdomain: "corte-2f9.pages.dev" });
    }
    if (call.url.endsWith("/upload-token")) return json({ jwt: "jwt-1" });
    if (call.url.endsWith("/pages/assets/check-missing")) return json([]);
    if (call.url.endsWith("/pages/assets/upsert-hashes")) return json({});
    if (call.method === "POST" && call.url.endsWith("/deployments")) {
      return json({ id: "dep-9", url: "https://0a1b2c3d.corte-2f9.pages.dev", environment: "production" });
    }
    return undefined;
  });

  const result = await new PagesProvider("api-token", "acc", API).publish({
    dir: root,
    site: "corte",
    branch: "main",
    dryRun: false,
  });

  assert.equal(result.url, "https://corte-2f9.pages.dev");
  assert.equal(result.subdomain, "corte-2f9.pages.dev");
});
