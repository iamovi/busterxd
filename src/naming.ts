import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

const MAX_PROJECT_NAME = 58;

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/^@[^/]+\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_PROJECT_NAME)
    .replace(/-+$/, "");
  return slug || "site";
}

export async function inferProjectName(dir: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(join(resolve(dir), "package.json"), "utf8")) as { name?: unknown };
    if (typeof pkg.name === "string" && pkg.name.trim()) return slugify(pkg.name);
  } catch {
    // no package.json, fall back to the directory name
  }
  return slugify(basename(resolve(dir)));
}
