import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { collectFiles, loadIgnore, type SiteFile } from "./files.js";
import type { PagesClient, UploadAsset } from "./pages.js";

const MAX_BATCH_FILES = 40;
const MAX_BATCH_BYTES = 12 * 1024 * 1024;
const UPLOAD_CONCURRENCY = 3;

export type DeployEvent =
  | { type: "scan"; files: number; bytes: number }
  | { type: "upload"; done: number; total: number }
  | { type: "deploy"; url: string };

export interface DeployOptions {
  dir: string;
  project: string;
  branch: string;
  message?: string;
  onEvent?: (event: DeployEvent) => void;
}

export interface DeployResult {
  url: string;
  deploymentId: string;
  files: number;
  bytes: number;
  uploaded: number;
  cached: number;
}

function batches(files: SiteFile[]): SiteFile[][] {
  const sorted = [...files].sort((a, b) => b.size - a.size);
  const result: SiteFile[][] = [];
  let current: SiteFile[] = [];
  let bytes = 0;
  for (const file of sorted) {
    if (current.length > 0 && (current.length >= MAX_BATCH_FILES || bytes + file.size > MAX_BATCH_BYTES)) {
      result.push(current);
      current = [];
      bytes = 0;
    }
    current.push(file);
    bytes += file.size;
  }
  if (current.length > 0) result.push(current);
  return result;
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++]!;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

export async function deploySite(client: PagesClient, options: DeployOptions): Promise<DeployResult> {
  const ignore = await loadIgnore(options.dir);
  const files = await collectFiles(options.dir, ignore);
  if (files.length === 0) {
    throw new Error(`No files to publish in ${options.dir}`);
  }
  const bytes = files.reduce((total, file) => total + file.size, 0);
  options.onEvent?.({ type: "scan", files: files.length, bytes });

  await client.ensureProject(options.project);
  const jwt = await client.uploadToken(options.project);
  const missing = new Set(await client.checkMissing(jwt, files.map((file) => file.hash)));
  const pending = files.filter((file) => missing.has(file.hash));

  let done = 0;
  await runPool(batches(pending), UPLOAD_CONCURRENCY, async (batch) => {
    const assets: UploadAsset[] = await Promise.all(
      batch.map(async (file) => ({
        key: file.hash,
        value: (await readFile(join(options.dir, file.path))).toString("base64"),
        metadata: { contentType: file.contentType },
        base64: true as const,
      })),
    );
    await client.uploadAssets(jwt, assets);
    done += batch.length;
    options.onEvent?.({ type: "upload", done, total: pending.length });
  });

  await client.upsertHashes(jwt, files.map((file) => file.hash));

  const manifest = Object.fromEntries(files.map((file) => [`/${file.path}`, file.hash]));
  const deployment = await client.createDeployment(options.project, {
    branch: options.branch,
    manifest,
    commitMessage: options.message,
  });
  options.onEvent?.({ type: "deploy", url: deployment.url });

  return {
    url: deployment.url,
    deploymentId: deployment.id,
    files: files.length,
    bytes,
    uploaded: pending.length,
    cached: files.length - pending.length,
  };
}
