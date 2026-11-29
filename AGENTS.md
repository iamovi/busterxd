# AGENTS.md

## What this is

`busterxd` is a Node/TypeScript CLI that publishes a static folder to Cloudflare Pages (`*.pages.dev`) or GitHub Pages (`<user>.github.io/<repo>`). It is a client for free tiers, not a hosting service: no server, no object storage, no domain.

## Commands

```sh
npm install
npm run typecheck   # tsc --noEmit
npm test            # node:test via tsx, no network
npm run build       # tsc -> dist/, bin is dist/cli.js
node dist/cli.js --help
```

## Layout

| File | Responsibility |
| --- | --- |
| `src/cli.ts` | commander wiring, output formatting, provider selection |
| `src/config.ts` | `~/.busterxd/credentials.json` (0600), env overrides, legacy migration |
| `src/files.ts` | directory walk, Pages asset hash, content types, `.busterxdignore` globs |
| `src/naming.ts` | site name from `package.json`, then folder name |
| `src/provider.ts` | `Provider` interface, shared types, `ProviderError` |
| `src/providers/pages.ts` | Pages API client and publish flow |
| `src/providers/github.ts` | Git Data API blobs/tree/commit/ref plus Pages enablement |
| `src/pool.ts` | bounded concurrency helper |
| `src/open.ts` | open a URL in the browser |

## Conventions

- ESM with `module: NodeNext`; relative imports need a `.js` extension.
- No runtime dependencies beyond `commander`.
- Tests stub `globalThis.fetch`; nothing touches the network.
- Throw `ProviderError` for API failures and plain `Error` for usage errors.
- Keep deploy output stable: two-space indent, aligned labels.

## Gotchas

- Pages asset endpoints (`/pages/assets/*`) authenticate with the deployment JWT from `upload-token`, not the API token.
- A Pages manifest maps `"/path"` to a 32-hex asset key; the server dedupes on that key.
- That key is not sha256. Cloudflare derives it as `blake3(base64(contents) + extensionWithoutDot).hex.slice(0, 32)`, mirroring wrangler's `createFileHasher`. Any other digest is accepted by `/pages/assets/upload` (`successful_key_count: 1`) but the asset is never stored, so the deployment serves HTTP 500 with an empty body.
- A GitHub tree created without `base_tree` is a full snapshot. That is intentional: every deploy mirrors the folder.
- GitHub Pages requires `source: { branch, path: "/" }` and a public repo on the free plan.
