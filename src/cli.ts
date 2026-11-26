#!/usr/bin/env node
import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import { clearCredentials, credentialsFromEnv, credentialsPath, loadCredentials, saveCredentials } from "./config.js";
import { deploySite } from "./deploy.js";
import { inferProjectName, slugify } from "./naming.js";
import { PagesApiError, PagesClient } from "./pages.js";

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function client(): Promise<PagesClient> {
  const credentials = await loadCredentials();
  if (!credentials) {
    throw new Error("Not logged in. Run `busterxd login`, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.");
  }
  return new PagesClient(credentials.token, credentials.accountId, process.env.BUSTERXD_API_URL);
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

const program = new Command();

program
  .name("busterxd")
  .description("Publish a folder of static files to the web in one command.")
  .version(version);

program
  .command("login")
  .description("Save Cloudflare credentials to ~/.busterxd/credentials.json")
  .option("--token <token>", "API token with Account > Cloudflare Pages > Edit")
  .option("--account <id>", "Cloudflare account ID")
  .action(async (options: { token?: string; account?: string }) => {
    const token = options.token ?? (await ask("API token: "));
    const accountId = options.account ?? (await ask("Account ID: "));
    if (!token || !accountId) throw new Error("Both a token and an account ID are required.");
    const projects = await new PagesClient(token, accountId, process.env.BUSTERXD_API_URL).listProjects();
    const path = await saveCredentials({ token, accountId });
    const count = `${projects.length} project${projects.length === 1 ? "" : "s"}`;
    console.log(`Logged in to account ${accountId} (${count}).`);
    console.log(`Credentials saved to ${path}`);
  });

program
  .command("whoami")
  .description("Show the account and token in use")
  .action(async () => {
    const credentials = await loadCredentials();
    if (!credentials) throw new Error("Not logged in. Run `busterxd login`.");
    console.log(`account  ${credentials.accountId}`);
    console.log(`token    ${credentials.token.slice(0, 6)}… (${credentials.token.length} chars)`);
    console.log(`source   ${credentialsFromEnv() ? "environment" : credentialsPath()}`);
  });

program
  .command("logout")
  .description("Remove saved credentials")
  .action(async () => {
    await clearCredentials();
    console.log(`Removed ${credentialsPath()}`);
  });

program
  .command("deploy [dir] [name]")
  .description("Publish a folder of static files")
  .option("--preview", "Deploy to a preview branch instead of production")
  .option("-b, --branch <branch>", "Branch to deploy to")
  .option("-m, --message <message>", "Deployment message")
  .action(
    async (
      dirArg: string | undefined,
      nameArg: string | undefined,
      options: { preview?: boolean; branch?: string; message?: string },
    ) => {
      const dir = resolve(dirArg ?? ".");
      const info = await stat(dir).catch(() => null);
      if (!info?.isDirectory()) throw new Error(`Not a directory: ${dir}`);
      const project = nameArg ? slugify(nameArg) : await inferProjectName(dir);
      const branch = options.branch ?? (options.preview ? "preview" : "main");
      const pages = await client();
      const result = await deploySite(pages, {
        dir,
        project,
        branch,
        message: options.message,
        onEvent: (event) => {
          if (event.type === "upload" && process.stderr.isTTY) {
            process.stderr.write(`\r  upload   ${event.done}/${event.total}`);
            if (event.done === event.total) process.stderr.write("\n");
          }
        },
      });
      console.log(`\n  project  ${project}`);
      console.log(`  branch   ${branch}`);
      console.log(`  files    ${result.files} (${formatBytes(result.bytes)})`);
      console.log(`  upload   ${result.uploaded} new, ${result.cached} cached`);
      console.log(`  url      ${result.url}\n`);
    },
  );

program
  .command("list [project]")
  .description("List projects, or the deployments of one project")
  .action(async (project?: string) => {
    const pages = await client();
    if (!project) {
      const projects = await pages.listProjects();
      if (projects.length === 0) {
        console.log("No projects yet. Run `busterxd deploy`.");
        return;
      }
      for (const item of projects) console.log(`${item.name.padEnd(28)} ${item.url ?? ""}`);
      return;
    }
    const deployments = await pages.listDeployments(project);
    if (deployments.length === 0) {
      console.log(`No deployments for ${project}.`);
      return;
    }
    for (const item of deployments) {
      console.log(`${item.id.slice(0, 8)}  ${item.environment.padEnd(10)} ${item.createdOn.padEnd(26)} ${item.url}`);
    }
  });

program
  .command("rollback <project> [deployment]")
  .description("Roll a project back to an earlier deployment")
  .action(async (project: string, deployment?: string) => {
    const pages = await client();
    const info = await pages.getProject(project);
    if (!info) throw new Error(`Project not found: ${project}`);
    const deployments = await pages.listDeployments(project);
    const current = info.canonicalDeployment?.id;
    const target = deployment
      ? deployments.find((item) => item.id === deployment || item.id.startsWith(deployment))
      : deployments.find((item) => item.id !== current);
    if (!target) throw new Error("No earlier deployment to roll back to.");
    const result = await pages.rollback(project, target.id);
    console.log(`Rolled back ${project} to ${target.id.slice(0, 8)} → ${result.url}`);
  });

program
  .command("teardown <project>")
  .description("Delete a project and everything published to it")
  .option("-y, --yes", "Skip confirmation")
  .action(async (project: string, options: { yes?: boolean }) => {
    if (!options.yes) throw new Error(`Refusing to delete ${project} without --yes.`);
    await (await client()).deleteProject(project);
    console.log(`Deleted ${project}.`);
  });

program.parseAsync().catch((error: unknown) => {
  const message =
    error instanceof PagesApiError
      ? `${error.message} [HTTP ${error.status}]`
      : error instanceof Error
        ? error.message
        : String(error);
  console.error(`error: ${message}`);
  process.exitCode = 1;
});
