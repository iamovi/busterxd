# AGENTS.md

Guidance for anyone (human or agent) working in this repository.

## What this is

`busterxd` is a Node/TypeScript CLI that publishes a static folder to the web in one command.
It targets free tiers only: no server, no object storage, no domain, no payment method.

- Default provider: Cloudflare Pages -> `https://<subdomain>.pages.dev`
- Alternate providers: GitHub Pages -> `https://<user>.github.io/<repo>`,
  Netlify -> `https://<site>.netlify.app`

## Commit identity

Every commit belongs to the repository owner. Use the existing git config and never add
attribution trailers.

- Author: `Hasan Ovi <hasanovi.human@gmail.com>` (set via `git config user.name/user.email`)
- **No** `Co-authored-by:` trailer
- **No** "Generated with", "Made by", or any other AI/tool notice in messages, code, or docs
- Commit messages: lowercase `type: summary` (`feat:`, `fix:`, `build:`, `docs:`, `test:`),
  imperative mood, wrapped at 72 characters

Before committing: `git config user.name` and `git config user.email` must print the values
above. If they do not, set them again - a fresh sandbox may lose global config.

## Commands

```sh
npm install
npm run typecheck   # tsc --noEmit
npm test            # node:test via tsx, no network access
npm run build       # wipes dist/, then tsc
node dist/cli.js --help
npm pack --dry-run  # inspect what would be published
```

`npm run build` runs `npm run clean` first. `tsc` never deletes output for removed source
files, so skipping the clean ships dead modules in the tarball.

## Layout

| File | Responsibility |
| --- | --- |
| `src/cli.ts` | commander wiring, output formatting, provider selection |
| `src/config.ts` | `~/.busterxd/credentials.json` (0600), env overrides, legacy migration |
| `src/files.ts` | directory walk, provider-supplied file hashing, content types, `.busterxdignore` |
| `src/naming.ts` | site name from `package.json`, then folder name |
| `src/provider.ts` | `Provider` interface, `ProviderName`/`PROVIDERS`, shared types, `ProviderError` |
| `src/providers/pages.ts` | Cloudflare Pages API client and publish flow |
| `src/providers/github.ts` | Git Data API blobs/tree/commit/ref plus Pages enablement |
| `src/providers/netlify.ts` | Netlify sites/deploys client, SHA1 manifest upload, restore |
| `src/pool.ts` | bounded concurrency helper |
| `src/open.ts` | open a URL in the browser |
| `src/update.ts` | daily registry check, 24h cache in `update.json`, silent on failure |
| `src/http.ts` | fetch wrapper: retries dropped connections, formats network errors |

Adding a provider means implementing `Provider` in `src/provider.ts`, adding its name to
`ProviderName` and `PROVIDERS`, adding credentials to `src/config.ts`, and wiring it in
`createProvider` in `src/cli.ts`. Nothing else should need to know which provider is active.

## Conventions

- ESM, `module: NodeNext`; relative imports need the `.js` extension.
- Runtime dependencies: `commander` and `@noble/hashes` only. Adding more needs a reason
  bigger than convenience.
- Tests stub `globalThis.fetch`; nothing in the suite touches the network.
- `ProviderError` for API failures, plain `Error` for usage errors.
- Deploy output is stable on purpose: two-space indent, aligned labels.

## Cloudflare Pages

Publishing a folder is four steps:

1. `GET /accounts/:id/pages/projects/:name` - create the project if missing (`409` means it exists).
2. `GET .../pages/projects/:name/upload-token` - short-lived JWT for the asset endpoints.
3. `POST /pages/assets/check-missing` - which hashes the edge already has (dedupe).
4. `POST /pages/assets/upload`, then `POST /pages/assets/upsert-hashes`, then
   `POST .../deployments` with a `multipart/form-data` manifest, `branch`, `commit_message`.

Endpoints under `/pages/assets/*` authenticate with that deployment JWT, not the API token.

The account ID is optional. `GET /accounts` resolves it when a token can see exactly one account;
`login` and `createProvider` both go through `resolveAccountId` in `src/cli.ts`.

### Asset keys

The manifest maps `"/path"` to a 32-hex key, and the server dedupes on that key. The key is
**not** sha256:

```
blake3(base64(contents) + extensionWithoutDot).hex.slice(0, 32)
```

This mirrors wrangler's `createFileHasher`. Any other digest is accepted by
`/pages/assets/upload` (it returns `successful_key_count: 1`) but the asset is never stored,
and the deployment then serves **HTTP 500 with an empty body**. If a deploy "succeeds" but the
URL 500s, suspect the key derivation first. `assetHash()` in `src/files.ts` is the single
source of truth and is covered by a test.

### Names and URLs

- Project names are unique per account; **subdomains are globally unique**. Deploying
  `my-site` when someone already owns `my-site.pages.dev` yields a project named `my-site`
  with a subdomain like `my-site-8as.pages.dev`. No API call can fix this; only a different
  name can.
- Report `https://<project.subdomain>` for production-branch deploys. The deployment object's
  `url` (`<hash>.<subdomain>.pages.dev`) is an immutable per-deploy alias, not the site URL.
- The `deployments` list endpoint omits `files`; fetch a single deployment to inspect the
  manifest.

## GitHub provider

Uses the Git Data API: create blobs, build a tree, commit, then move the ref. A tree created
without `base_tree` is a full snapshot, which is intentional - every deploy mirrors the folder
and deletes anything no longer present. Never point this provider at a repository that holds
source you want to keep.

Needs a token that can create repos and enable Pages. Fine-grained tokens without those
permissions fail with `403 Resource not accessible by integration`. Pages requires
`source: { branch, path: "/" }` and a public repo on the free plan. No preview deploys.

## Netlify provider

Uses the Netlify deploy API at `https://api.netlify.com/api/v1`:

1. `GET /sites?name=:name` looks for an exact site name; `POST /sites` with `{ name }` creates
   it. A taken name is a `422`, not a suffix.
2. `POST /sites/:id/deploys` with `{ files, draft, branch }`. `files` maps paths **without a
   leading slash** to the SHA1 of their contents. The response's `required` array lists the
   digests the server does not have.
3. `PUT /deploys/:id/files/:path` uploads each required file as `application/octet-stream`.
   Paths are URL-encoded per segment; names containing `#` or `?` are rejected because Netlify
   cannot serve them.
4. `GET /deploys/:id` is polled until `state` is `ready`; `error` fails with
   `error_message`. The wait is capped at two minutes.

Hashes are **SHA1** (`node:crypto`), not the Pages asset key. `collectFiles` accepts a hasher
so each provider supplies its own. Production reports the site's `ssl_url`; a draft reports the
deploy's own URL.

Rollback restores the newest earlier production deploy with
`POST /sites/:id/deploys/:deploy/restore`. `list` reads `GET /sites` and
`GET /sites/:id/deploys`. `teardown` deletes the site, which removes every deploy.

## Testing

- `node:test` + `assert/strict`, run through `tsx`.
- `test/pages.test.ts`, `test/github.test.ts`, and `test/netlify.test.ts` assert on the exact
  request bodies sent to the API. Keep them passing - they encode the wire format.
- Fixtures are written to temp directories; nothing is left behind.

## Release

1. `npm run typecheck && npm test && npm run build`
2. `npm pack --dry-run` - expect `dist/**` only, roughly 30 kB packed / 135 kB unpacked
3. `npm publish` (the name is unscoped, so it publishes public by default)
4. `npm view busterxd version` to confirm

`prepublishOnly` runs typecheck, tests, and build, so a broken tree cannot be published.

## Gotchas

- `dist/` and `node_modules/` are git-ignored; the published package ships `dist/` and `bin/`.
- `bin/busterxd.js` is committed on purpose. Pointing `bin` straight at `dist/cli.js` makes npm
  warn `No bin file found` on a fresh clone, because `dist/` is git-ignored.
- npm's publish warning `"script name X was invalid and removed"` is cosmetic: it reports path
  normalization (`./bin/busterxd.js` -> `bin/busterxd.js`). The packed package.json keeps `bin`.
- Version numbers that were unpublished stay burned on the registry forever. `busterxd`
  1.0.0 and 1.0.1 are spent by a prior owner, so the first real release is 1.0.2.
- Credentials live at `~/.busterxd/credentials.json`, never in the repo. Environment
  variables override the file.
- The update check must never delay a command: it reads `update.json` synchronously and refreshes
  from a detached `__update-check` child, which must not spawn another (guard in `notifyUpdate`).
- Retries live in `fetchWithRetry`. Destructive calls pass `retry: false` so a delete is never sent twice.
- Env precedence for GitHub tokens: `BUSTERXD_GITHUB_TOKEN` -> `GITHUB_TOKEN` -> `GH_TOKEN`.
- Env precedence for Netlify tokens: `BUSTERXD_NETLIFY_TOKEN` -> `NETLIFY_AUTH_TOKEN`.
- Netlify hashes are SHA1. Never reuse `assetHash()` there; the Pages key is BLAKE3-based.
- Secrets configured in the hosting workspace are injected when a conversation starts. A
  value added mid-conversation is invisible to the running session - restart or start a new
  conversation instead of debugging the command.
- `.busterxdignore` follows `.gitignore` syntax and applies on top of the built-in ignores
  (`node_modules`, hidden files).
