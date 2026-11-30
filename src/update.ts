import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./config.js";

const REGISTRY = "https://registry.npmjs.org/busterxd/latest";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 1500;

interface Cache {
  checkedAt: number;
  latest: string | null;
}

function cachePath(dir: string): string {
  return join(dir, "update.json");
}

function parts(version: string): number[] {
  return version
    .replace(/^v/, "")
    .split("-")[0]!
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
}

export function compareVersions(left: string, right: string): number {
  const a = parts(left);
  const b = parts(right);
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function cachedLatest(options: { dir?: string; now?: number; maxAgeMs?: number } = {}): {
  known: boolean;
  latest: string | null;
} {
  const now = options.now ?? Date.now();
  const maxAge = options.maxAgeMs ?? MAX_AGE_MS;
  try {
    const cache = JSON.parse(readFileSync(cachePath(options.dir ?? configDir()), "utf8")) as Cache;
    if (typeof cache.checkedAt !== "number" || now - cache.checkedAt >= maxAge) return { known: false, latest: null };
    return { known: true, latest: typeof cache.latest === "string" ? cache.latest : null };
  } catch {
    return { known: false, latest: null };
  }
}

async function fetchLatest(fetchImpl: typeof fetch): Promise<string | null> {
  try {
    const response = await fetchImpl(REGISTRY, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return null;
    const body = (await response.json()) as { version?: unknown };
    return typeof body.version === "string" ? body.version : null;
  } catch {
    return null;
  }
}

export async function refresh(options: { dir?: string; fetchImpl?: typeof fetch; now?: number } = {}): Promise<string | null> {
  const dir = options.dir ?? configDir();
  const latest = await fetchLatest(options.fetchImpl ?? fetch);
  const cache: Cache = { checkedAt: options.now ?? Date.now(), latest };
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(cachePath(dir), `${JSON.stringify(cache)}\n`);
  } catch {
    // a read-only home is not worth failing a command over
  }
  return latest;
}

export function refreshInBackground(script: string): void {
  try {
    const child = spawn(process.execPath, [script, "__update-check"], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
  } catch {
    // never block or fail a command because of an update check
  }
}
