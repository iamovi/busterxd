# busterxd

Publish a folder of static files to the web in one command.

```sh
npm install -g busterxd
busterxd login
busterxd deploy ./dist
```

That prints a live URL such as `https://my-site.pages.dev`. No config file, no build step, no server, no domain, no credit card.

Full documentation lives at **[iamovi.github.io/busterxd](https://iamovi.github.io/busterxd/)**. The docs source is in [`docs/`](docs/) and builds with Astro Starlight.

## Why

Publishing a static folder should be one command and cost nothing. `busterxd` runs on free tiers you can actually get without a payment method:

| Provider | URL | Cost | Notes |
| --- | --- | --- | --- |
| `pages` (default) | `https://<site>.pages.dev` | $0 | Cloudflare Pages. Unlimited bandwidth and requests, 20,000 files, previews, rollback. No card. |
| `github` | `https://<user>.github.io/<site>/` | $0 | GitHub Pages. Uses the token you already have, but path-based URLs, 1 GB per site, no previews. |
| `netlify` | `https://<site>.netlify.app` | $0 | Netlify. SHA1 content-addressed uploads, draft deploys, one-call restore. No card. |

All three are clients for infrastructure you already get for free. Nothing is hosted by this project.

## Install

```sh
npm install -g busterxd
```

Requires Node 18 or newer. You can also run it without installing:

```sh
npx busterxd --help
npx github:iamovi/busterxd --help
```

## Updates

`busterxd` asks the registry at most once a day and prints a single line when a newer version exists:

```
busterxd 1.3.0 is available (you have 1.2.1). Run npm i -g busterxd
```

The refresh runs in a detached background process, so a command exits at the same speed whether or not a check is due. The check is skipped when output is not a terminal, when `CI` is set, or when `BUSTERXD_NO_UPDATE_CHECK=1`. A failed check is cached too, so a bad network is not retried all day, and a check never fails a command.

## Quickstart: Cloudflare Pages

1. Create a free account at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up). No payment method is needed for Pages.
2. Go to **My Profile → API Tokens → Create Token → Create Custom Token**.
   - Name: `busterxd`
   - Permissions: **Account → Cloudflare Pages → Edit**
   - Account resources: your account
   - Create the token and copy it once.
3. Save the token:

```sh
busterxd login --token <token>
```

The account ID is detected from the token, so there is nothing else to look up. If the token can see several accounts, `login` lists them and asks which one to use; `--account <id>` skips the question.

4. Publish:

```sh
mkdir demo && echo '<h1>hello</h1>' > demo/index.html
busterxd deploy demo my-first-site
```

If someone already owns that name on `pages.dev`, Cloudflare appends a suffix, for example
`my-first-site-8as.pages.dev`. The URL printed at the end is always the real one.

5. Open it:

```sh
busterxd open my-first-site
```

## Quickstart: GitHub Pages

1. Create a token at [github.com/settings/tokens](https://github.com/settings/tokens) with the **`repo`** scope (classic), or a fine-grained token with **Administration: Read and write** and **Contents: Read and write** on your account.
2. Log in:

```sh
busterxd login --provider github --token <token>
```

3. Publish:

```sh
busterxd deploy ./dist my-site --provider github
```

This creates the public repository `my-site`, commits your files, and enables Pages. The first build takes about a minute.

Every deploy replaces the whole repository tree, so a file you delete locally disappears from the site. Point this provider only at a repository you are happy to overwrite.

## Quickstart: Netlify

1. Create a personal access token at [app.netlify.com/user/applications#personal-access-tokens](https://app.netlify.com/user/applications#personal-access-tokens). Name it `busterxd` and copy the value.
2. Log in:

```sh
busterxd login --provider netlify --token <token>
```

3. Publish:

```sh
busterxd deploy ./dist my-site --provider netlify
```

This creates the site if it does not exist, uploads only the files Netlify does not already have, and prints the live `netlify.app` URL. Site names are globally unique, so a name that is already taken is an error rather than a suffix.

`--preview` creates a draft deploy with its own URL; it does not replace production. Rollback restores an earlier production deploy.

## Commands

```sh
busterxd deploy [dir] [site]     # publish; both arguments optional
busterxd deploy ./dist --preview # https://preview.<site>.pages.dev
busterxd deploy ./dist --dry-run # show what would upload, publish nothing
busterxd deploy ./dist -m "copy tweak"
busterxd deploy ./dist my-site --provider netlify
busterxd list                    # all sites
busterxd list my-site            # deployments of one site
busterxd rollback my-site        # previous deployment
busterxd rollback my-site <id>   # specific deployment
busterxd open my-site            # open in the browser
busterxd teardown my-site --yes  # delete the site
busterxd whoami                  # configured providers
busterxd logout [--provider]     # remove credentials
```

> **`teardown` deletes things.** With the default provider it deletes the Pages project. With
> `--provider github` it deletes the **entire repository**, because that repository is the site.
> With `--provider netlify` it deletes the site and every deploy in it.

Every command accepts `-p, --provider pages|github|netlify`. The default is `pages`, or `BUSTERXD_PROVIDER` if set.

If you omit the site name, `busterxd` uses `package.json`'s `name`, then the folder name. Names are lowercased and hyphenated.

Output:

```
  provider pages
  site     my-site
  branch   main
  files    42 (1.8 MB)
  upload   3 new, 39 cached
  url      https://my-site.pages.dev
```

## How it works

**pages** makes the same four calls Wrangler makes:

1. `GET .../upload-token` — deployment-scoped JWT
2. `POST /pages/assets/check-missing` — hashes the server already has
3. `POST /pages/assets/upload` — only the missing files, base64
4. `POST .../deployments` — manifest plus branch, which flips traffic atomically

Files are content-addressed, so redeploying an unchanged site uploads nothing. Deployments are immutable, so rollback is one API call.

**github** creates a blob per unique file, builds one tree (a full snapshot, not a patch), commits it on `main`, moves the branch, and enables Pages. Rollback moves the branch back to an earlier commit. Preview branches are not supported by GitHub Pages.

**netlify** creates or finds the site, then creates a deploy with a manifest mapping each path to its SHA1. Netlify returns the digests it is missing; `busterxd` uploads only those, waits for the deploy to become `ready`, and reports the site URL. Draft deploys are used for previews, and rollback restores an earlier production deploy.

## Network failures

A request that dies before reaching the server is retried twice with a short backoff, which covers the usual dropped connection on flaky wifi or a proxy that resets TLS. Deletes are never retried, and HTTP errors are reported as-is rather than retried.

```
error: network error: read ECONNRESET (ECONNRESET). Check the connection and retry.
```

## Ignoring files

Add `.busterxdignore` to the folder you publish, with gitignore-like syntax:

```
*.map
private/
/assets/drafts/
```

Dotfiles, `node_modules/`, and `.git/` are always skipped, except `.well-known/`. Files named `_headers` and `_redirects` are uploaded as-is and applied by Cloudflare or Netlify.

## Limits

Cloudflare Pages free plan:

| | |
| --- | --- |
| Files per site | 20,000 |
| File size | 25 MiB |
| Deployments | 500 per month |
| Bandwidth | unlimited |
| Requests | unlimited |
| TLS | free on `*.pages.dev` |
| Custom domains | 100 per site, free (needs a domain you own) |

GitHub Pages free plan: 1 GB per site, 100 GB/month soft bandwidth, 10 builds/hour, public repositories only, and no commercial use.

Netlify free plan: 100 GB bandwidth/month, 300 build minutes/month (not used by `busterxd`), 100 sites per team, and free TLS on `*.netlify.app`. Check [Netlify's pricing page](https://www.netlify.com/pricing/) for current numbers.

## Credentials

Stored in `~/.busterxd/credentials.json`, mode `0600`. Override with:

| Variable | Provider |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` (+ optional `CLOUDFLARE_ACCOUNT_ID`) | pages |
| `BUSTERXD_GITHUB_TOKEN` or `GITHUB_TOKEN` (+ optional `GITHUB_OWNER`) | github |
| `BUSTERXD_NETLIFY_TOKEN` or `NETLIFY_AUTH_TOKEN` | netlify |
| `BUSTERXD_PROVIDER` | default provider |
| `BUSTERXD_CONFIG_DIR` | config location |
| `BUSTERXD_API_URL` / `BUSTERXD_GITHUB_API_URL` / `BUSTERXD_NETLIFY_API_URL` | API base URLs, for testing |
| `BUSTERXD_NO_UPDATE_CHECK` | set to `1` to silence the update notice |

Environment variables win over the file, so CI needs no login.

## FAQ

**Do I need an account and a token?** Yes. The site is created inside your own Cloudflare, GitHub, or Netlify account, so publishing needs a credential that proves the account is yours. Setup takes about a minute and happens once; after that `deploy` needs nothing but the folder. There is no anonymous mode, because that would mean every site lived in an account owned by this project, which needs a server and abuse handling.

**Which provider should I use?** Cloudflare Pages is the default: unlimited bandwidth, the largest file count, and the simplest setup. Use GitHub Pages when the site should live in a GitHub repository and previews do not matter. Use Netlify when you already work in Netlify or want SHA1 content-addressed uploads with draft deploys.

**Can I publish from CI without logging in?** Yes. Set `CLOUDFLARE_API_TOKEN`, a GitHub token, or `NETLIFY_AUTH_TOKEN` in the environment and run `busterxd deploy ./dist`. Environment variables win over the saved file, so no `busterxd login` is needed.

**Can I use my own domain?** Yes on all three, from the provider dashboard: Cloudflare's Custom domains tab, GitHub's Pages settings, or Netlify's domain settings. `busterxd` does not need to own a domain, which is why it can be free.

**Why not `*.busterxd.com`?** That needs a registered domain, wildcard DNS, and wildcard TLS. That is a paid product, not a CLI.

**Password protection?** Put the site behind Cloudflare Access (free for up to 50 users) in the dashboard. Netlify offers password protection on paid plans, and GitHub Pages has no built-in password layer.

**Does it build my site?** No. You build, `busterxd` publishes the output directory. That is the whole point.

## Development

```sh
npm install
npm test        # node:test, no network
npm run build   # tsc -> dist/
node dist/cli.js --help
```

## License

MIT
