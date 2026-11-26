import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GithubProvider } from "../src/providers/github.js";

interface Call {
  url: string;
  method: string;
  body: string;
}

const API = "https://github.test";

function json(result: unknown, status = 200): Response {
  return new Response(JSON.stringify(result), { status, headers: { "Content-Type": "application/json" } });
}

function installFetch(t: test.TestContext, handler: (call: Call) => Response | undefined): Call[] {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), method: init.method ?? "GET", body: String(init.body ?? "") };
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
  const root = await mkdtemp(join(tmpdir(), "busterxd-gh-"));
  await writeFile(join(root, "index.html"), "<h1>hi</h1>");
  await writeFile(join(root, "style.css"), "body{}");
  return root;
}

function repoRoutes(owner: string, name: string, state: { head?: string; pages?: boolean; created?: boolean }) {
  return (call: Call): Response | undefined => {
    if (call.url.endsWith("/user")) return json({ login: owner });
    if (call.url.endsWith(`/repos/${owner}/${name}`) && call.method === "GET") {
      return state.created ? json({ name, private: false, html_url: "" }) : json({ message: "Not Found" }, 404);
    }
    if (call.url.endsWith("/user/repos") && call.method === "POST") {
      state.created = true;
      return json({ name, private: false, html_url: "" });
    }
    if (call.url.endsWith("/git/blobs")) return json({ sha: "blob-1" });
    if (call.url.endsWith("/git/trees")) return json({ sha: "tree-1" });
    if (call.url.endsWith("/git/ref/heads/main")) {
      return state.head ? json({ object: { sha: state.head } }) : json({ message: "Not Found" }, 404);
    }
    if (call.url.endsWith("/git/commits")) return json({ sha: "commit-1" });
    if (call.url.endsWith("/git/refs") && call.method === "POST") return json({});
    if (call.url.endsWith("/git/refs/heads/main") && call.method === "PATCH") return json({});
    if (call.url.endsWith("/pages") && call.method === "GET") {
      return state.pages ? json({ html_url: `https://${owner}.github.io/${name}/` }) : json({ message: "Not Found" }, 404);
    }
    if (call.url.endsWith("/pages") && (call.method === "POST" || call.method === "PUT")) {
      state.pages = true;
      return json({ html_url: `https://${owner}.github.io/${name}/` });
    }
    return undefined;
  };
}

test("github: publishes a first commit and enables Pages", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  const state: { head?: string; pages?: boolean; created?: boolean } = {};
  const calls = installFetch(t, repoRoutes("octo", "demo", state));

  const result = await new GithubProvider("gh-token", undefined, API).publish({
    dir: root,
    site: "demo",
    branch: "main",
    dryRun: false,
  });

  assert.equal(result.url, "https://octo.github.io/demo/");
  assert.equal(result.deploymentId, "commit-1");
  assert.equal(result.files, 2);
  assert.equal(result.uploaded, 2);

  const tree = calls.find((call) => call.url.endsWith("/git/trees"));
  assert.ok(tree);
  const entries = JSON.parse(tree.body) as { tree: Array<{ path: string; sha: string; mode: string }> };
  assert.deepEqual(entries.tree.map((entry) => entry.path), ["index.html", "style.css"]);
  assert.equal(entries.tree[0]?.mode, "100644");

  const commit = calls.find((call) => call.url.endsWith("/git/commits"));
  assert.ok(commit);
  assert.deepEqual(JSON.parse(commit.body).parents, []);

  const ref = calls.find((call) => call.url.endsWith("/git/refs") && call.method === "POST");
  assert.ok(ref);
  assert.equal(JSON.parse(ref.body).ref, "refs/heads/main");
});

test("github: reuses the existing repository and ref on later publishes", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  const state = { head: "head-1", pages: true, created: true };
  const calls = installFetch(t, repoRoutes("octo", "demo", state));

  await new GithubProvider("gh-token", undefined, API).publish({
    dir: root,
    site: "demo",
    branch: "main",
    dryRun: false,
  });

  assert.equal(calls.some((call) => call.url.endsWith("/user/repos")), false);
  const commit = calls.find((call) => call.url.endsWith("/git/commits"));
  assert.ok(commit);
  assert.deepEqual(JSON.parse(commit.body).parents, ["head-1"]);
  assert.ok(calls.some((call) => call.url.endsWith("/git/refs/heads/main") && call.method === "PATCH"));
});

test("github: dry run makes no writes", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  const calls = installFetch(t, (call) => {
    if (call.url.endsWith("/user")) return json({ login: "octo" });
    return undefined;
  });

  const result = await new GithubProvider("gh-token", undefined, API).publish({
    dir: root,
    site: "demo",
    branch: "main",
    dryRun: true,
  });

  assert.equal(result.dryRun, true);
  assert.equal(result.url, "https://octo.github.io/demo/");
  assert.equal(calls.length, 1);
});

test("github: refuses preview branches", async (t) => {
  const root = await site();
  t.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(
    new GithubProvider("gh-token", "octo", API).publish({ dir: root, site: "demo", branch: "preview", dryRun: false }),
    /preview branches are not supported/,
  );
});

test("github: rollback moves the branch to the previous commit", async (t) => {
  const calls = installFetch(t, (call) => {
    if (call.url.endsWith("/user")) return json({ login: "octo" });
    if (call.url.includes("/commits?")) {
      return json([
        { sha: "commit-2", commit: { message: "b", committer: { date: "2026-01-02" } } },
        { sha: "commit-1", commit: { message: "a", committer: { date: "2026-01-01" } } },
      ]);
    }
    if (call.url.endsWith("/git/refs/heads/main") && call.method === "PATCH") return json({});
    if (call.url.endsWith("/pages")) return json({ html_url: "https://octo.github.io/demo/" });
    return undefined;
  });

  const url = await new GithubProvider("gh-token", "octo", API).rollback("demo");

  assert.equal(url, "https://octo.github.io/demo/");
  const patch = calls.find((call) => call.method === "PATCH");
  assert.ok(patch);
  assert.equal(JSON.parse(patch.body).sha, "commit-1");
});

test("github: teardown deletes the repository", async (t) => {
  const calls = installFetch(t, (call) => {
    if (call.url.endsWith("/user")) return json({ login: "octo" });
    if (call.url.endsWith("/repos/octo/demo") && call.method === "DELETE") return new Response(null, { status: 204 });
    return undefined;
  });

  await new GithubProvider("gh-token", undefined, API).teardown("demo");
  assert.ok(calls.some((call) => call.method === "DELETE" && call.url.endsWith("/repos/octo/demo")));
});
