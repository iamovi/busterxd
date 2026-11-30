#!/usr/bin/env node
import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import { clearCredentials, credentialsFromEnv, credentialsPath, loadCredentials, saveProviderCredentials } from "./config.js";
import { inferProjectName, slugify } from "./naming.js";
import { openInBrowser } from "./open.js";
import { PROVIDERS, ProviderError, type Provider, type ProviderName, type PublishEvent } from "./provider.js";
import { GithubProvider } from "./providers/github.js";
import { NetlifyClient, NetlifyProvider } from "./providers/netlify.js";
import { PagesClient, PagesProvider } from "./providers/pages.js";
import { describeNetworkError } from "./http.js";
import { cachedLatest, compareVersions, refresh, refreshInBackground } from "./update.js";

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };

const program = new Command();

program
  .name("busterxd")
  .description("Publish a folder of static files to the web in one command.")
  .version(version);

function resolveProviderName(local?: string): ProviderName {
  const value = local ?? process.env.BUSTERXD_PROVIDER ?? "pages";
  if (!PROVIDERS.includes(value as ProviderName)) {
    throw new Error(`Unknown provider: ${value}. Choose one of: ${PROVIDERS.join(", ")}.`);
  }
  return value as ProviderName;
}

async function resolveAccountId(client: PagesClient, provided?: string): Promise<string> {
  if (provided) return provided;
  const accounts = await client.accounts();
  if (accounts.length === 1) return accounts[0]!.id;
  if (accounts.length === 0) {
    throw new Error("This token cannot see any Cloudflare account. Recreate it with Account → Cloudflare Pages → Edit.");
  }
  if (!process.stdin.isTTY) {
    const list = accounts.map((account) => `${account.name} (${account.id})`).join(", ");
    throw new Error(`This token can see several accounts: ${list}. Pass --account <id>.`);
  }
  console.log("This token can see several accounts:");
  for (const account of accounts) console.log(`  ${account.id}  ${account.name}`);
  const answer = await ask("Account ID: ");
  if (!answer) throw new Error("An account ID is required.");
  return answer;
}

async function createProvider(name: ProviderName): Promise<Provider> {
  const credentials = await loadCredentials();
  if (name === "pages") {
    if (!credentials.pages) {
      throw new Error(
        "No Cloudflare credentials. Run `busterxd login --provider pages`, or set CLOUDFLARE_API_TOKEN.",
      );
    }
    const baseUrl = process.env.BUSTERXD_API_URL;
    let accountId = credentials.pages.accountId;
    if (!accountId) {
      accountId = await resolveAccountId(new PagesClient(credentials.pages.token, undefined, baseUrl));
      if (!credentialsFromEnv().pages) {
        await saveProviderCredentials("pages", { token: credentials.pages.token, accountId });
      }
    }
    return new PagesProvider(credentials.pages.token, accountId, baseUrl);
  }
  if (name === "netlify") {
    if (!credentials.netlify) {
      throw new Error(
        "No Netlify credentials. Run `busterxd login --provider netlify`, or set NETLIFY_AUTH_TOKEN.",
      );
    }
    return new NetlifyProvider(credentials.netlify.token, process.env.BUSTERXD_NETLIFY_API_URL);
  }
  if (!credentials.github) {
    throw new Error("No GitHub credentials. Run `busterxd login --provider github`, or set GITHUB_TOKEN.");
  }
  return new GithubProvider(credentials.github.token, credentials.github.owner, process.env.BUSTERXD_GITHUB_API_URL);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function mask(token: string): string {
  return token.length <= 10 ? `${token.slice(0, 2)}…` : `${token.slice(0, 6)}…${token.slice(-4)}`;
}

function progress(event: PublishEvent): void {
  if (event.type === "upload" && process.stderr.isTTY) {
    process.stderr.write(`\r  upload   ${event.done}/${event.total}`);
    if (event.done === event.total) process.stderr.write("\n");
  }
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

program
  .command("login")
  .description("Save provider credentials to ~/.busterxd/credentials.json")
  .option("-p, --provider <provider>", "pages (default), github or netlify")
  .option("--token <token>", "API token")
  .option("--account <id>", "Cloudflare account ID (pages); detected from the token if omitted")
  .option("--owner <login>", "GitHub user or organization (github)")
  .action(async (options: { provider?: string; token?: string; account?: string; owner?: string }) => {
    const name = resolveProviderName(options.provider);
    if (name === "pages") {
      if (!options.token) {
        console.log("Create a token: https://dash.cloudflare.com/profile/api-tokens");
        console.log("  Permission: Account → Cloudflare Pages → Edit");
        console.log("");
      }
      const token = options.token ?? (await ask("Cloudflare API token: "));
      if (!token) throw new Error("A Cloudflare API token is required.");
      const accountId = await resolveAccountId(new PagesClient(token, options.account, process.env.BUSTERXD_API_URL), options.account);
      const sites = await new PagesClient(token, accountId, process.env.BUSTERXD_API_URL).listProjects();
      const path = await saveProviderCredentials("pages", { token, accountId });
      console.log(`Logged in to Cloudflare account ${accountId} (${sites.length} project${sites.length === 1 ? "" : "s"}).`);
      console.log(`Credentials saved to ${path}`);
      return;
    }
    if (name === "netlify") {
      if (!options.token) {
        console.log("Create a token: https://app.netlify.com/user/applications#personal-access-tokens");
        console.log("");
      }
      const token =
        options.token ??
        process.env.BUSTERXD_NETLIFY_TOKEN ??
        process.env.NETLIFY_AUTH_TOKEN ??
        (await ask("Netlify personal access token: "));
      if (!token) throw new Error("A Netlify personal access token is required.");
      const sites = await new NetlifyClient(token, process.env.BUSTERXD_NETLIFY_API_URL).allSites();
      const path = await saveProviderCredentials("netlify", { token });
      console.log(`Logged in to Netlify (${sites.length} site${sites.length === 1 ? "" : "s"}).`);
      console.log(`Credentials saved to ${path}`);
      return;
    }
    const token = options.token ?? process.env.GITHUB_TOKEN ?? (await ask("GitHub token: "));
    if (!token) throw new Error("A GitHub token is required.");
    const provider = new GithubProvider(token, options.owner, process.env.BUSTERXD_GITHUB_API_URL);
    const owner = await provider.account();
    const path = await saveProviderCredentials("github", { token, owner });
    console.log(`Logged in to GitHub as ${owner}.`);
    console.log(`Credentials saved to ${path}`);
  });

program
  .command("whoami")
  .description("Show the configured providers")
  .action(async () => {
    const credentials = await loadCredentials();
    const env = credentialsFromEnv();
    if (!credentials.pages && !credentials.github && !credentials.netlify) {
      throw new Error("Not logged in. Run `busterxd login`.");
    }
    if (credentials.pages) {
      console.log(`pages    ${mask(credentials.pages.token)}  account ${credentials.pages.accountId ?? "unresolved"}  ${env.pages ? "environment" : credentialsPath()}`);
    }
    if (credentials.github) {
      console.log(`github   ${mask(credentials.github.token)}  ${credentials.github.owner ?? "token owner"}  ${env.github ? "environment" : credentialsPath()}`);
    }
    if (credentials.netlify) {
      console.log(`netlify  ${mask(credentials.netlify.token)}  ${env.netlify ? "environment" : credentialsPath()}`);
    }
  });

program
  .command("logout")
  .description("Remove saved credentials")
  .option("-p, --provider <provider>", "only remove one provider")
  .action(async (options: { provider?: string }) => {
    const provider = options.provider ? resolveProviderName(options.provider) : undefined;
    await clearCredentials(provider);
    console.log(provider ? `Removed ${provider} credentials.` : `Removed ${credentialsPath()}`);
  });

program
  .command("deploy [dir] [site]")
  .description("Publish a folder of static files")
  .option("-p, --provider <provider>", "pages (default), github or netlify")
  .option("--preview", "Deploy to a preview branch instead of production")
  .option("-b, --branch <branch>", "Branch to deploy to")
  .option("-m, --message <message>", "Deployment message")
  .option("--dry-run", "Show what would be published without publishing")
  .action(
    async (
      dirArg: string | undefined,
      siteArg: string | undefined,
      options: { provider?: string; preview?: boolean; branch?: string; message?: string; dryRun?: boolean },
    ) => {
      const dir = resolve(dirArg ?? ".");
      const info = await stat(dir).catch(() => null);
      if (!info?.isDirectory()) throw new Error(`Not a directory: ${dir}`);
      const name = resolveProviderName(options.provider);
      const provider = await createProvider(name);
      const site = siteArg ? slugify(siteArg) : await inferProjectName(dir);
      const branch = options.branch ?? (options.preview ? "preview" : "main");

      const result = await provider.publish({
        dir,
        site,
        branch,
        message: options.message,
        dryRun: Boolean(options.dryRun),
        onEvent: progress,
      });

      console.log(`\n  provider ${name}`);
      console.log(`  site     ${site}`);
      console.log(`  branch   ${branch}`);
      console.log(`  files    ${result.files} (${formatBytes(result.bytes)})`);
      console.log(`  upload   ${result.uploaded} new, ${result.cached} cached`);
      console.log(`  ${result.dryRun ? "would be" : "url     "} ${result.url}`);
      if (result.subdomain && result.subdomain !== `${site}.pages.dev`) {
        console.log(`  note     ${site}.pages.dev is taken, this site is live at ${result.url}`);
      }
      if (result.dryRun) console.log("\n  dry run: nothing was published\n");
      else if (name === "github") console.log("  note     GitHub Pages takes about a minute to build\n");
      else console.log("");
    },
  );

program
  .command("list [site]")
  .description("List sites, or the deployments of one site")
  .option("-p, --provider <provider>", "pages (default), github or netlify")
  .action(async (site: string | undefined, options: { provider?: string }) => {
    const provider = await createProvider(resolveProviderName(options.provider));
    if (!site) {
      const sites = await provider.listSites();
      if (sites.length === 0) {
        console.log("No sites yet. Run `busterxd deploy`.");
        return;
      }
      for (const item of sites) console.log(`${item.name.padEnd(28)} ${item.url ?? ""}`);
      return;
    }
    const deployments = await provider.listDeployments(site);
    if (deployments.length === 0) {
      console.log(`No deployments for ${site}.`);
      return;
    }
    for (const item of deployments) {
      console.log(`${item.id.slice(0, 8)}  ${item.environment.padEnd(10)} ${item.createdOn.padEnd(26)} ${item.url}`);
    }
  });

program
  .command("rollback <site> [deployment]")
  .description("Roll a site back to an earlier deployment")
  .option("-p, --provider <provider>", "pages (default), github or netlify")
  .action(async (site: string, deployment: string | undefined, options: { provider?: string }) => {
    const provider = await createProvider(resolveProviderName(options.provider));
    const url = await provider.rollback(site, deployment);
    console.log(`Rolled back ${site} → ${url}`);
  });

program
  .command("teardown <site>")
  .description("Delete a site and everything published to it")
  .option("-p, --provider <provider>", "pages (default), github or netlify")
  .option("-y, --yes", "Skip confirmation")
  .action(async (site: string, options: { provider?: string; yes?: boolean }) => {
    const name = resolveProviderName(options.provider);
    if (!options.yes) throw new Error(`Refusing to delete ${site} without --yes.`);
    await (await createProvider(name)).teardown(site);
    console.log(`Deleted ${site} (${name}).`);
  });

program
  .command("open <site>")
  .description("Open a published site in the browser")
  .option("-p, --provider <provider>", "pages (default), github or netlify")
  .action(async (site: string, options: { provider?: string }) => {
    const provider = await createProvider(resolveProviderName(options.provider));
    const url = await provider.siteUrl(site);
    if (!url) throw new Error(`No published site named ${site}.`);
    console.log(url);
    if (!openInBrowser(url)) console.log("Could not open a browser; use the URL above.");
  });

const updateNoticeWanted = process.env.BUSTERXD_NO_UPDATE_CHECK !== "1" && !process.env.CI && process.stderr.isTTY;

function notifyUpdate(): void {
  if (!updateNoticeWanted) return;
  if (process.argv.includes("__update-check")) return;
  const { known, latest } = cachedLatest();
  if (known) {
    if (latest && compareVersions(latest, version) > 0) {
      process.stderr.write(`\nbusterxd ${latest} is available (you have ${version}). Run npm i -g busterxd\n`);
    }
    return;
  }
  if (process.argv[1]) refreshInBackground(process.argv[1]);
}

program
  .command("__update-check", { hidden: true })
  .description("Refresh the cached latest version")
  .action(async () => {
    await refresh();
  });

program
  .parseAsync()
  .catch((error: unknown) => {
  const network = describeNetworkError(error);
  const message = network
    ? `network error: ${network}. Check the connection and retry.`
    : error instanceof ProviderError
      ? `${error.message} [HTTP ${error.status}]`
      : error instanceof Error
        ? error.message
        : String(error);
  console.error(`error: ${message}`);
  process.exitCode = 1;
})
  .finally(() => notifyUpdate());
