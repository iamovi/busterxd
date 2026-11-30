import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NetlifyProvider } from "../src/providers/netlify.js";

interface Call {
  url: string;
  method: string;
  body: unknown;
  init: RequestInit;
}

const API = "https://api.test";

function json(result: unknown, status = 200): Response {
  return new Response(JSON.stringify(result), { status, headers: { "Content-Type": "application/json" } });
}

function empty(status = 204): Response {
  return new Response(null, { status });
}

function installFetch(t: test.TestContext, handler: (call: Call) => Response | undefined): Call[] {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), method: init.method ?? "GET", body: init.body, init };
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
  const root = await mkdtemp(join(tmpdir(), "busterxd-netlify-"));
  await writeFile(join(root, "index.html"), "<h1>hi</h1>");
  await writeFile(join(root, "style.css"), "body{}");
  return root;
}

function sha1(value: string): string {
  return createHash("sha1").update(value).digest("hex");
}

test("netlify: uploads required files and publishes a sha1 manifest", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  const indexSha = sha1("<h1>hi</h1>");
  const styleSha = sha1("body{}");
  let manifest: unknown;
  let upload: Buffer | undefined;

  const calls = installFetch(t, (call) => {
    if (call.method === "GET" && call.url === `${API}/sites?name=my-site&per_page=100`) {
      return json([{ id: "site-1", name: "my-site", ssl_url: "https://my-site.netlify.app" }]);
    }
    if (call.method === "POST" && call.url === `${API}/sites/site-1/deploys`) {
      manifest = JSON.parse(String(call.body));
      return json({ id: "deploy-1", state: "uploading", required: [styleSha] });
    }
    if (call.method === "PUT" && call.url === `${API}/deploys/deploy-1/files/style.css`) {
      upload = call.body as Buffer;
      return json({ path: "style.css", sha: styleSha });
    }
    if (call.method === "GET" && call.url === `${API}/deploys/deploy-1`) {
      return json({ id: "deploy-1", state: "ready" });
    }
    return undefined;
  });

  const result = await new NetlifyProvider("nf-token", API).publish({
    dir: root,
    site: "my-site",
    branch: "main",
    dryRun: false,
  });

  assert.equal(result.url, "https://my-site.netlify.app");
  assert.equal(result.deploymentId, "deploy-1");
  assert.equal(result.uploaded, 1);
  assert.equal(result.cached, 1);
  assert.equal(result.dryRun, false);
  assert.deepEqual(manifest, {
    files: { "index.html": indexSha, "style.css": styleSha },
    draft: false,
  });
  assert.ok(upload);
  assert.equal(upload.toString(), "body{}");

  const deployCall = calls.find((call) => call.method === "POST");
  assert.ok(deployCall);
  assert.equal(new Headers(deployCall.init.headers).get("Authorization"), "Bearer nf-token");
  assert.equal(new Headers(deployCall.init.headers).get("Content-Type"), "application/json");

  const uploadCall = calls.find((call) => call.method === "PUT");
  assert.ok(uploadCall);
  assert.equal(new Headers(uploadCall.init.headers).get("Authorization"), "Bearer nf-token");
  assert.equal(new Headers(uploadCall.init.headers).get("Content-Type"), "application/octet-stream");
});

test("netlify: dry run diffs against the published files", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  const calls = installFetch(t, (call) => {
    if (call.method === "GET" && call.url === `${API}/sites?name=preview&per_page=100`) {
      return json([{ id: "site-2", name: "preview", ssl_url: "https://preview.netlify.app" }]);
    }
    if (call.method === "GET" && call.url === `${API}/sites/site-2/files`) {
      return json([{ path: "index.html", sha: sha1("<h1>hi</h1>") }, { path: "old.css", sha: "old" }]);
    }
    return undefined;
  });

  const result = await new NetlifyProvider("nf-token", API).publish({
    dir: root,
    site: "preview",
    branch: "main",
    dryRun: true,
  });

  assert.equal(result.url, "https://preview.netlify.app");
  assert.equal(result.files, 2);
  assert.equal(result.uploaded, 1);
  assert.equal(result.cached, 1);
  assert.equal(result.dryRun, true);
  assert.equal(calls.every((call) => call.method === "GET"), true);
});

test("netlify: creates a missing site and uses a draft deploy for previews", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  const indexSha = sha1("<h1>hi</h1>");
  const styleSha = sha1("body{}");
  let siteBody: unknown;
  let deployBody: unknown;

  installFetch(t, (call) => {
    if (call.method === "GET" && call.url === `${API}/sites?name=fresh&per_page=100`) return json([]);
    if (call.method === "POST" && call.url === `${API}/sites`) {
      siteBody = JSON.parse(String(call.body));
      return json({ id: "site-3", name: "fresh", ssl_url: "https://fresh.netlify.app" }, 201);
    }
    if (call.method === "POST" && call.url === `${API}/sites/site-3/deploys`) {
      deployBody = JSON.parse(String(call.body));
      return json({ id: "deploy-3", state: "uploading", required: [indexSha, styleSha] });
    }
    if (call.method === "PUT" && call.url.startsWith(`${API}/deploys/deploy-3/files/`)) {
      return json({});
    }
    if (call.method === "GET" && call.url === `${API}/deploys/deploy-3`) {
      return json({ id: "deploy-3", state: "ready", deploy_ssl_url: "https://deploy-3--fresh.netlify.app" });
    }
    return undefined;
  });

  const result = await new NetlifyProvider("nf-token", API).publish({
    dir: root,
    site: "fresh",
    branch: "preview",
    dryRun: false,
  });

  assert.deepEqual(siteBody, { name: "fresh" });
  assert.deepEqual(deployBody, {
    files: { "index.html": indexSha, "style.css": styleSha },
    draft: true,
    branch: "preview",
  });
  assert.equal(result.url, "https://deploy-3--fresh.netlify.app");
  assert.equal(result.uploaded, 2);
  assert.equal(result.cached, 0);
});

test("netlify: lists deployments and restores the previous production deploy", async (t) => {
  const site = {
    id: "site-1",
    name: "demo",
    ssl_url: "https://demo.netlify.app",
    published_deploy: { id: "d2" },
  };
  const deploys = [
    { id: "d3", state: "ready", draft: true, created_at: "2024-03-03T00:00:00Z", deploy_ssl_url: "https://d3--demo.netlify.app" },
    { id: "d2", state: "ready", created_at: "2024-03-02T00:00:00Z", deploy_ssl_url: "https://d2--demo.netlify.app" },
    { id: "d1", state: "ready", created_at: "2024-03-01T00:00:00Z", deploy_ssl_url: "https://d1--demo.netlify.app" },
  ];
  const calls = installFetch(t, (call) => {
    if (call.method === "GET" && call.url === `${API}/sites?name=demo&per_page=100`) return json([site]);
    if (call.method === "GET" && call.url === `${API}/sites/site-1/deploys?per_page=100`) return json(deploys);
    if (call.method === "POST" && call.url === `${API}/sites/site-1/deploys/d1/restore`) return json({ id: "d1" }, 201);
    return undefined;
  });

  const provider = new NetlifyProvider("nf-token", API);
  const list = await provider.listDeployments("demo");
  assert.deepEqual(list, [
    { id: "d3", url: "https://d3--demo.netlify.app", environment: "preview", createdOn: "2024-03-03T00:00:00Z" },
    { id: "d2", url: "https://d2--demo.netlify.app", environment: "production", createdOn: "2024-03-02T00:00:00Z" },
    { id: "d1", url: "https://d1--demo.netlify.app", environment: "production", createdOn: "2024-03-01T00:00:00Z" },
  ]);

  const url = await provider.rollback("demo");
  assert.equal(url, "https://demo.netlify.app");
  assert.equal(calls.some((call) => call.method === "POST"), true);
});

test("netlify: lists sites with their public URLs", async (t) => {
  installFetch(t, (call) => {
    if (call.method === "GET" && call.url === `${API}/sites?per_page=100&page=1`) {
      return json([
        { id: "site-1", name: "demo", ssl_url: "https://demo.netlify.app" },
        { id: "site-2", name: "bare", url: "http://bare.netlify.app" },
      ]);
    }
    return undefined;
  });

  assert.deepEqual(await new NetlifyProvider("nf-token", API).listSites(), [
    { name: "demo", url: "https://demo.netlify.app" },
    { name: "bare", url: "http://bare.netlify.app" },
  ]);
});

test("netlify: teardown deletes the site", async (t) => {
  const calls = installFetch(t, (call) => {
    if (call.method === "GET" && call.url === `${API}/sites?name=demo&per_page=100`) {
      return json([{ id: "site-1", name: "demo" }]);
    }
    if (call.method === "DELETE" && call.url === `${API}/sites/site-1`) return empty();
    return undefined;
  });

  await new NetlifyProvider("nf-token", API).teardown("demo");
  assert.equal(calls.some((call) => call.method === "DELETE"), true);
});

test("netlify: rejects filenames Netlify cannot serve", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "busterxd-netlify-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a#b.html"), "x");

  const calls = installFetch(t, () => undefined);
  await assert.rejects(
    new NetlifyProvider("nf-token", API).publish({
      dir: root,
      site: "demo",
      branch: "main",
      dryRun: false,
    }),
    /cannot contain # or \?/,
  );
  assert.equal(calls.length, 0);
});

test("netlify: API failures surface the Netlify error message", async (t) => {
  installFetch(t, (call) => {
    if (call.method === "GET" && call.url === `${API}/sites?per_page=100&page=1`) {
      return json({ message: "invalid token" }, 401);
    }
    return undefined;
  });

  await assert.rejects(new NetlifyProvider("nf-token", API).listSites(), /invalid token/);
});
