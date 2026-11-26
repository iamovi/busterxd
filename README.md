# busterxd

Publish a folder of static files to the web in one command.

`busterxd` uploads a directory to Cloudflare Pages and gives you a `*.pages.dev` URL. No config file, no build step, no domain, no credit card, no storage bucket.

```sh
npm install -g busterxd
busterxd login
busterxd deploy ./dist
```

## Why it exists

surge.sh is a nice workflow, but it owns `surge.sh` and charges $30/month for password protection and redirects. `busterxd` is the free version of that workflow: it talks to the Cloudflare Pages direct-upload API, which on the free plan gives you unlimited bandwidth and requests, 20,000 files per site, 25 MiB per file, free TLS, preview URLs, and rollback.

Nothing to host. Nothing to pay for. No payment method on file.

## Requirements

- Node 18 or newer
- A free Cloudflare account (no card required for Pages)

## Setup

1. Create an API token: dash.cloudflare.com → My Profile → API Tokens → Create Token → Custom token
   - Permissions: **Account → Cloudflare Pages → Edit**
2. Find your account ID: dash.cloudflare.com → Workers & Pages → **Account ID** in the sidebar
3. Save the credentials:

```sh
busterxd login --token <token> --account <account-id>
# or answer the prompts
busterxd login
```

Credentials are written to `~/.busterxd/credentials.json` with mode `0600`. `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` take precedence over the file, so CI never needs to log in.

## Usage

```sh
busterxd deploy ./dist my-site         # publish; project name optional
busterxd deploy ./dist --preview       # https://preview.my-site.pages.dev
busterxd deploy ./dist -m "copy tweak" # deployment message
busterxd list                          # projects
busterxd list my-site                  # deployments of one project
busterxd rollback my-site              # back to the previous deployment
busterxd rollback my-site <deployment> # or a specific one
busterxd teardown my-site --yes
busterxd whoami
```

If you omit the project name, `busterxd` uses `package.json`'s `name`, then the folder name.

```
  project  my-site
  branch   main
  files    42 (1.8 MB)
  upload   3 new, 39 cached
  url      https://my-site.pages.dev
```

`--preview` deploys to a non-production branch, so production keeps serving until you deploy to `main` again.

## How it works

Four API calls, the same ones Wrangler makes:

1. `GET .../upload-token` — deployment-scoped JWT
2. `POST /pages/assets/check-missing` — which hashes the server already has
3. `POST /pages/assets/upload` — only the missing files, base64 encoded
4. `POST .../deployments` — manifest plus branch, which flips traffic atomically

Files are content-addressed, so redeploying an unchanged site uploads nothing. Deployments are immutable, so `rollback` is a single API call.

## Ignoring files

Drop a `.busterxdignore` at the root of the published folder. Syntax is gitignore-like:

```
*.map
private/
/assets/drafts/
```

Dotfiles, `node_modules/`, and `.git/` are always skipped, with the exception of `.well-known/`.

Files named `_headers` and `_redirects` are uploaded as-is and Cloudflare applies them.

## Limits (Cloudflare Pages free plan)

| | |
| --- | --- |
| Files per project | 20,000 |
| File size | 25 MiB |
| Deployments | 500 per month |
| Bandwidth | unlimited |
| Requests | unlimited |
| TLS | free on `*.pages.dev` |
| Custom domains | 100 per project, free (needs a domain you own) |

## Development

```sh
npm install
npm test        # node:test, no network
npm run build   # tsc -> dist/
node dist/cli.js --help
```

Set `BUSTERXD_API_URL` to point the CLI at a mock API server.

## Roadmap

- GitHub Pages adapter (`user.github.io/repo`, no new account)
- `--dry-run`
- `busterxd open`
- password gating through Cloudflare Access

## License

MIT
