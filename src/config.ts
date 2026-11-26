import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Credentials {
  token: string;
  accountId: string;
}

export function configDir(): string {
  return process.env.BUSTERXD_CONFIG_DIR ?? join(homedir(), ".busterxd");
}

export function credentialsPath(): string {
  return join(configDir(), "credentials.json");
}

export function credentialsFromEnv(): Credentials | null {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  return token && accountId ? { token, accountId } : null;
}

export async function loadCredentials(): Promise<Credentials | null> {
  const fromEnv = credentialsFromEnv();
  if (fromEnv) return fromEnv;
  try {
    const parsed = JSON.parse(await readFile(credentialsPath(), "utf8")) as Partial<Credentials>;
    if (!parsed.token || !parsed.accountId) return null;
    return { token: parsed.token, accountId: parsed.accountId };
  } catch {
    return null;
  }
}

export async function saveCredentials(credentials: Credentials): Promise<string> {
  await mkdir(configDir(), { recursive: true, mode: 0o700 });
  const path = credentialsPath();
  await writeFile(path, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}

export async function clearCredentials(): Promise<void> {
  await rm(credentialsPath(), { force: true });
}
