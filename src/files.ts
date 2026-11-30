import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export interface SiteFile {
  path: string;
  size: number;
  hash: string;
  contentType: string;
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  pdf: "application/pdf",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

const DEFAULT_IGNORES = [".git/", "node_modules/", ".busterxdignore", ".DS_Store", "*.log"];

export function contentTypeFor(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === "*") {
      if (glob[i + 1] === "*") {
        out += ".*";
        i += glob[i + 2] === "/" ? 2 : 1;
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else {
      out += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

export type IgnoreMatcher = (path: string) => boolean;

export function createIgnore(patterns: string[]): IgnoreMatcher {
  const rules = patterns.map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  const matchers = rules.map((rule) => {
    const dirOnly = rule.endsWith("/");
    const rootRelative = /^\.?\//.test(rule);
    const body = rule.replace(/^\.?\//, "").replace(/\/+$/, "");
    const anchored = rootRelative || body.includes("/");
    const pattern = globToRegExp(body);
    if (anchored) {
      return (path: string) => pattern.test(path) || (dirOnly && path.startsWith(`${body}/`));
    }
    return (path: string) => path.split("/").some((segment) => pattern.test(segment));
  });
  return (path) => matchers.some((matches) => matches(path));
}

export async function loadIgnore(root: string): Promise<IgnoreMatcher> {
  let extra: string[] = [];
  try {
    extra = (await readFile(join(root, ".busterxdignore"), "utf8")).split(/\r?\n/);
  } catch {
    // optional file
  }
  return createIgnore([...DEFAULT_IGNORES, ...extra]);
}

function isHidden(segment: string): boolean {
  return segment.startsWith(".") && segment !== ".well-known";
}

// Cloudflare Pages content-addresses assets with the first 32 hex chars of
// BLAKE3 over base64(contents) followed by the extension without its dot.
// Keys must match exactly or the upload is accepted but never served.
export function assetHash(contents: Buffer, path: string): string {
  const input = contents.toString("base64") + extname(path).slice(1);
  return bytesToHex(blake3(new TextEncoder().encode(input))).slice(0, 32);
}

export type FileHasher = (contents: Buffer, path: string) => string;

export async function collectFiles(
  root: string,
  ignore: IgnoreMatcher,
  hash: FileHasher = assetHash,
): Promise<SiteFile[]> {
  const files: SiteFile[] = [];

  async function visit(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = join(dir, entry.name);
      const path = relative(root, absolute).split(sep).join("/");
      if (entry.isDirectory()) {
        if (isHidden(entry.name) || ignore(path) || ignore(`${path}/`)) continue;
        await visit(absolute);
      } else if (entry.isFile()) {
        if (isHidden(entry.name) || ignore(path)) continue;
        const contents = await readFile(absolute);
        files.push({
          path,
          size: contents.byteLength,
          hash: hash(contents, path),
          contentType: contentTypeFor(path),
        });
      }
    }
  }

  await visit(root);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
