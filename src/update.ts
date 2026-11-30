import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configDir } from "./config.js";

const REGISTRY = "https://registry.npmjs.org/busterxd/latest";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface Cache {
  checkedAt: number;
  latest: string;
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

async function fetchLatest(fetchImpl: typeof fetch): Promise<string | null> {
  try {
    const response = await fetchImpl(REGISTRY, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { version?: unknown };
    return typeof body.version === "string" ? body.version : null;
  } catch {
    return null;
  }
}

export async function checkForUpdate(options: {
  current: string;
  dir?: string;
  fetchImpl?: typeof fetch;
  now?: number;
  maxAgeMs?: number;
}): Promise<string | null> {
  const dir = options.dir ?? configDir();
  const path = join(dir, "update.json");
  const now = options.now ?? Date.now();
  const maxAge = options.maxAgeMs ?? MAX_AGE_MS;

  let latest: string | null = null;
  try {
    const cache = JSON.parse(await readFile(path, "utf8")) as Cache;
    if (typeof cache.latest === "string" && now - cache.checkedAt < maxAge) latest = cache.latest;
  } catch {
    // no usable cache
  }

  if (!latest) {
    latest = await fetchLatest(options.fetchImpl ?? fetch);
    if (!latest) return null;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(path, `${JSON.stringify({ checkedAt: now, latest })}\n`);
    } catch {
      // a read-only home is not worth failing a deploy over
    }
  }

  return compareVersions(latest, options.current) > 0 ? latest : null;
}
