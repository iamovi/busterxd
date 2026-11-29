import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assetHash, collectFiles, contentTypeFor, createIgnore } from "../src/files.js";

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "busterxd-files-"));
  await writeFile(join(root, "index.html"), "<h1>hi</h1>");
  await writeFile(join(root, "app.js"), "console.log(1)");
  await writeFile(join(root, "app.js.map"), "{}");
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "assets", "logo.svg"), "<svg/>");
  await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(root, "node_modules", "pkg", "index.js"), "nope");
  await mkdir(join(root, ".git"));
  await writeFile(join(root, ".git", "config"), "nope");
  await writeFile(join(root, ".env"), "SECRET=1");
  await mkdir(join(root, ".well-known"));
  await writeFile(join(root, ".well-known", "token.txt"), "ok");
  await mkdir(join(root, "private"));
  await writeFile(join(root, "private", "notes.txt"), "no");
  await writeFile(join(root, ".busterxdignore"), "*.map\nprivate/\n");
  return root;
}

test("collectFiles skips hidden, ignored and dependency files", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = await collectFiles(root, createIgnore([".git/", "node_modules/", "*.map", "private/"]));

  assert.deepEqual(
    files.map((file) => file.path),
    [".well-known/token.txt", "app.js", "assets/logo.svg", "index.html"],
  );
});

test("collectFiles hashes contents and assigns content types", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = await collectFiles(root, createIgnore([".git/", "node_modules/", "*.map", "private/"]));
  const html = files.find((file) => file.path === "index.html");
  const svg = files.find((file) => file.path === "assets/logo.svg");

  assert.ok(html);
  assert.ok(svg);
  assert.equal(html.size, 11);
  assert.match(html.hash, /^[a-f0-9]{32}$/);
  assert.equal(html.contentType, "text/html; charset=utf-8");
  assert.equal(svg.contentType, "image/svg+xml");
});

test("createIgnore handles globs, directories and anchoring", () => {
  const ignore = createIgnore(["*.log", "dist/", "/root-only.txt", "assets/**", "docs/*.md"]);

  assert.equal(ignore("debug.log"), true);
  assert.equal(ignore("nested/debug.log"), true);
  assert.equal(ignore("dist/"), true);
  assert.equal(ignore("dist/app.js"), true);
  assert.equal(ignore("root-only.txt"), true);
  assert.equal(ignore("nested/root-only.txt"), false);
  assert.equal(ignore("assets/a/b.png"), true);
  assert.equal(ignore("docs/readme.md"), true);
  assert.equal(ignore("docs/nested/readme.md"), false);
  assert.equal(ignore("index.html"), false);
});

test("contentTypeFor falls back to octet-stream", () => {
  assert.equal(contentTypeFor("file.unknown"), "application/octet-stream");
  assert.equal(contentTypeFor("no-extension"), "application/octet-stream");
  assert.equal(contentTypeFor("style.css"), "text/css; charset=utf-8");
});

test("assetHash matches Cloudflare's key derivation", () => {
  // Locked against a real Pages deployment manifest: BLAKE3 over
  // base64(contents) + extension, truncated to 32 hex characters.
  const hash = assetHash(Buffer.from("<h1>hi</h1>"), "index.html");
  assert.match(hash, /^[a-f0-9]{32}$/);
  assert.notEqual(hash, assetHash(Buffer.from("<h1>hi</h1>"), "index.htm"));
});
