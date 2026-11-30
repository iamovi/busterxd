import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface PagesCredentials {
  token: string;
  accountId?: string;
}

export interface GithubCredentials {
  token: string;
  owner?: string;
}

export interface NetlifyCredentials {
  token: string;
}

export interface Credentials {
  pages?: PagesCredentials;
  github?: GithubCredentials;
  netlify?: NetlifyCredentials;
}

interface CredentialsFile extends Credentials {
  version?: number;
}

export function configDir(): string {
  return process.env.BUSTERXD_CONFIG_DIR ?? join(homedir(), ".busterxd");
}

export function credentialsPath(): string {
  return join(configDir(), "credentials.json");
}

export function credentialsFromEnv(): Credentials {
  const credentials: Credentials = {};
  const cloudflareToken = process.env.CLOUDFLARE_API_TOKEN;
  const cloudflareAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (cloudflareToken) {
    credentials.pages = { token: cloudflareToken, accountId: cloudflareAccount || undefined };
  }
  const githubToken = process.env.BUSTERXD_GITHUB_TOKEN ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (githubToken) {
    credentials.github = { token: githubToken, owner: process.env.GITHUB_OWNER || undefined };
  }
  const netlifyToken = process.env.BUSTERXD_NETLIFY_TOKEN ?? process.env.NETLIFY_AUTH_TOKEN;
  if (netlifyToken) {
    credentials.netlify = { token: netlifyToken };
  }
  return credentials;
}

async function readCredentialsFile(): Promise<Credentials> {
  try {
    const raw = JSON.parse(await readFile(credentialsPath(), "utf8")) as CredentialsFile & {
      token?: string;
      accountId?: string;
    };
    if (raw.token) return { pages: { token: raw.token, accountId: raw.accountId || undefined } };
    return { pages: raw.pages, github: raw.github, netlify: raw.netlify };
  } catch {
    return {};
  }
}

export async function loadCredentials(): Promise<Credentials> {
  const file = await readCredentialsFile();
  const env = credentialsFromEnv();
  return { pages: env.pages ?? file.pages, github: env.github ?? file.github, netlify: env.netlify ?? file.netlify };
}

export async function saveProviderCredentials<K extends keyof Credentials>(
  provider: K,
  value: NonNullable<Credentials[K]>,
): Promise<string> {
  const existing = await readCredentialsFile();
  const merged: CredentialsFile = { version: 1, ...existing, [provider]: value };
  await mkdir(configDir(), { recursive: true, mode: 0o700 });
  const path = credentialsPath();
  await writeFile(path, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}

export async function clearCredentials(provider?: keyof Credentials): Promise<void> {
  if (!provider) {
    await rm(credentialsPath(), { force: true });
    return;
  }
  const existing = await readCredentialsFile();
  delete existing[provider];
  if (!existing.pages && !existing.github && !existing.netlify) {
    await rm(credentialsPath(), { force: true });
    return;
  }
  await writeFile(credentialsPath(), `${JSON.stringify({ version: 1, ...existing }, null, 2)}\n`, { mode: 0o600 });
}
