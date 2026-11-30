import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { collectFiles, loadIgnore } from "../files.js";
import { fetchWithRetry } from "../http.js";
import { mapPool } from "../pool.js";
import {
  ProviderError,
  type DeploymentInfo,
  type Provider,
  type PublishInput,
  type PublishResult,
  type SiteInfo,
} from "../provider.js";

const DEFAULT_API = "https://api.cloudflare.com/client/v4";
const MAX_BATCH_FILES = 40;
const MAX_BATCH_BYTES = 12 * 1024 * 1024;
const UPLOAD_CONCURRENCY = 3;

interface Envelope<T> {
  success?: boolean;
  result?: T;
  errors?: Array<{ code: number; message: string }>;
}

interface RawProject {
  name: string;
  production_branch?: string;
  subdomain?: string;
  canonical_deployment?: RawDeployment;
}

interface RawDeployment {
  id: string;
  url: string;
  environment?: string;
  created_on?: string;
}

interface Project {
  name: string;
  productionBranch: string;
  url: string | null;
  subdomain: string | null;
  canonicalDeployment: { id: string; url: string } | null;
}

interface UploadAsset {
  key: string;
  value: string;
  metadata: { contentType: string };
  base64: true;
}

function toDeployment(raw: RawDeployment): DeploymentInfo {
  return {
    id: raw.id,
    url: raw.url,
    environment: raw.environment ?? "production",
    createdOn: raw.created_on ?? "",
  };
}

function toProject(raw: RawProject): Project {
  return {
    name: raw.name,
    productionBranch: raw.production_branch ?? "main",
    url: raw.subdomain ? `https://${raw.subdomain}` : null,
    subdomain: raw.subdomain ?? null,
    canonicalDeployment: raw.canonical_deployment
      ? { id: raw.canonical_deployment.id, url: raw.canonical_deployment.url }
      : null,
  };
}

export interface Account {
  id: string;
  name: string;
}

export class PagesClient {
  constructor(
    private readonly token: string,
    private accountId: string | undefined,
    private readonly baseUrl = DEFAULT_API,
  ) {}

  private acct(): string {
    if (!this.accountId) throw new Error("Missing Cloudflare account ID. Run `busterxd login`.");
    return this.accountId;
  }

  async accounts(): Promise<Account[]> {
    return this.request<Account[]>("/accounts?per_page=50");
  }

  private async request<T>(path: string, init: RequestInit = {}, token = this.token, retry = true): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const response = await fetchWithRetry(`${this.baseUrl}${path}`, { ...init, headers }, { retry });
    const text = await response.text();
    let body: Envelope<T> | null = null;
    try {
      body = text ? (JSON.parse(text) as Envelope<T>) : null;
    } catch {
      // non-JSON error page
    }
    if (!response.ok || !body?.success) {
      const detail =
        body?.errors?.map((error) => `${error.message} (${error.code})`).join("; ") ||
        response.statusText ||
        text.slice(0, 200);
      throw new ProviderError(detail, response.status, body?.errors?.[0]?.code ?? 0);
    }
    return body.result as T;
  }

  async getProject(name: string): Promise<Project | null> {
    try {
      return toProject(await this.request<RawProject>(`/accounts/${this.acct()}/pages/projects/${name}`));
    } catch (error) {
      if (error instanceof ProviderError && (error.status === 404 || error.code === 8000007)) return null;
      throw error;
    }
  }

  async createProject(name: string, productionBranch = "main"): Promise<Project> {
    try {
      return toProject(
        await this.request<RawProject>(`/accounts/${this.acct()}/pages/projects`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, production_branch: productionBranch }),
        }),
      );
    } catch (error) {
      if (error instanceof ProviderError && error.status === 409) {
        const existing = await this.getProject(name);
        if (existing) return existing;
      }
      throw error;
    }
  }

  async ensureProject(name: string, productionBranch = "main"): Promise<Project> {
    return (await this.getProject(name)) ?? (await this.createProject(name, productionBranch));
  }

  async listProjects(): Promise<Project[]> {
    return (await this.request<RawProject[]>(`/accounts/${this.acct()}/pages/projects`)).map(toProject);
  }

  async uploadToken(project: string): Promise<string> {
    const raw = await this.request<{ jwt: string }>(`/accounts/${this.acct()}/pages/projects/${project}/upload-token`);
    return raw.jwt;
  }

  async checkMissing(jwt: string, hashes: string[]): Promise<string[]> {
    return this.request<string[]>(
      "/pages/assets/check-missing",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hashes }) },
      jwt,
    );
  }

  async uploadAssets(jwt: string, assets: UploadAsset[]): Promise<void> {
    await this.request(
      "/pages/assets/upload",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(assets) },
      jwt,
    );
  }

  async upsertHashes(jwt: string, hashes: string[]): Promise<void> {
    await this.request(
      "/pages/assets/upsert-hashes",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hashes }) },
      jwt,
    );
  }

  async createDeployment(
    project: string,
    options: { branch: string; manifest: Record<string, string>; commitMessage?: string },
  ): Promise<DeploymentInfo> {
    const form = new FormData();
    form.set("manifest", JSON.stringify(options.manifest));
    form.set("branch", options.branch);
    if (options.commitMessage) form.set("commit_message", options.commitMessage);
    return toDeployment(
      await this.request<RawDeployment>(`/accounts/${this.acct()}/pages/projects/${project}/deployments`, {
        method: "POST",
        body: form,
      }),
    );
  }

  async listDeployments(project: string): Promise<DeploymentInfo[]> {
    const raw = await this.request<RawDeployment[]>(
      `/accounts/${this.acct()}/pages/projects/${project}/deployments?per_page=25`,
    );
    return raw.map(toDeployment);
  }

  async rollback(project: string, deploymentId: string): Promise<DeploymentInfo> {
    return toDeployment(
      await this.request<RawDeployment>(
        `/accounts/${this.acct()}/pages/projects/${project}/deployments/${deploymentId}/rollback`,
        { method: "POST" },
      ),
    );
  }

  async deleteProject(project: string): Promise<void> {
    await this.request(`/accounts/${this.acct()}/pages/projects/${project}`, { method: "DELETE" }, this.token, false);
  }
}

function batches<T extends { size: number }>(items: T[]): T[][] {
  const result: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of [...items].sort((a, b) => b.size - a.size)) {
    if (current.length > 0 && (current.length >= MAX_BATCH_FILES || bytes + item.size > MAX_BATCH_BYTES)) {
      result.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += item.size;
  }
  if (current.length > 0) result.push(current);
  return result;
}

export class PagesProvider implements Provider {
  readonly name = "pages" as const;
  private readonly client: PagesClient;

  constructor(token: string, accountId: string | undefined, baseUrl = DEFAULT_API) {
    this.client = new PagesClient(token, accountId, baseUrl);
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const files = await collectFiles(input.dir, await loadIgnore(input.dir));
    if (files.length === 0) throw new Error(`No files to publish in ${input.dir}`);
    const bytes = files.reduce((total, file) => total + file.size, 0);
    input.onEvent?.({ type: "scan", files: files.length, bytes });

    const existing = await this.client.getProject(input.site);
    const guessed = `https://${input.site}.pages.dev`;
    const url = existing?.url ?? guessed;
    const hashes = files.map((file) => file.hash);

    if (input.dryRun) {
      const missing = existing ? await this.client.checkMissing(await this.client.uploadToken(input.site), hashes) : hashes;
      return {
        url,
        deploymentId: "",
        files: files.length,
        bytes,
        uploaded: missing.length,
        cached: files.length - missing.length,
        dryRun: true,
        subdomain: existing?.subdomain ?? null,
      };
    }

    const project = await this.client.ensureProject(input.site);
    const jwt = await this.client.uploadToken(input.site);
    const missing = new Set(await this.client.checkMissing(jwt, hashes));
    const pending = files.filter((file) => missing.has(file.hash));

    let done = 0;
    await mapPool(batches(pending), UPLOAD_CONCURRENCY, async (batch) => {
      const assets: UploadAsset[] = await Promise.all(
        batch.map(async (file) => ({
          key: file.hash,
          value: (await readFile(join(input.dir, file.path))).toString("base64"),
          metadata: { contentType: file.contentType },
          base64: true as const,
        })),
      );
      await this.client.uploadAssets(jwt, assets);
      done += batch.length;
      input.onEvent?.({ type: "upload", done, total: pending.length });
    });

    await this.client.upsertHashes(jwt, hashes);

    const manifest = Object.fromEntries(files.map((file) => [`/${file.path}`, file.hash]));
    const deployment = await this.client.createDeployment(input.site, {
      branch: input.branch,
      manifest,
      commitMessage: input.message,
    });
    input.onEvent?.({ type: "deploy", url: deployment.url });

    const productionUrl = input.branch === project.productionBranch ? (project.url ?? guessed) : deployment.url;

    return {
      url: productionUrl,
      subdomain: project.subdomain,
      deploymentId: deployment.id,
      files: files.length,
      bytes,
      uploaded: pending.length,
      cached: files.length - pending.length,
      dryRun: false,
    };
  }

  async listSites(): Promise<SiteInfo[]> {
    return (await this.client.listProjects()).map((project) => ({ name: project.name, url: project.url }));
  }

  async listDeployments(site: string): Promise<DeploymentInfo[]> {
    return this.client.listDeployments(site);
  }

  async siteUrl(site: string): Promise<string | null> {
    return (await this.client.getProject(site))?.url ?? null;
  }

  async rollback(site: string, deployment?: string): Promise<string> {
    const project = await this.client.getProject(site);
    if (!project) throw new Error(`Project not found: ${site}`);
    const deployments = await this.client.listDeployments(site);
    const current = project.canonicalDeployment?.id;
    const target = deployment
      ? deployments.find((item) => item.id === deployment || item.id.startsWith(deployment))
      : deployments.find((item) => item.id !== current);
    if (!target) throw new Error("No earlier deployment to roll back to.");
    return (await this.client.rollback(site, target.id)).url;
  }

  async teardown(site: string): Promise<void> {
    await this.client.deleteProject(site);
  }
}
