import { createHash } from "node:crypto";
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

const DEFAULT_API = "https://api.netlify.com/api/v1";
const UPLOAD_CONCURRENCY = 8;
const DEPLOY_TIMEOUT_MS = 120_000;
const DEPLOY_POLL_MS = 1_000;

interface NetlifySite {
  id: string;
  name: string;
  url?: string;
  ssl_url?: string;
  published_deploy?: NetlifyDeploy | null;
}

interface NetlifyDeploy {
  id: string;
  state?: string;
  url?: string;
  ssl_url?: string;
  deploy_ssl_url?: string;
  draft?: boolean;
  branch?: string;
  required?: string[];
  error_message?: string | null;
  created_at?: string;
}

interface NetlifyFile {
  path: string;
  sha: string;
  size?: number;
  mime_type?: string;
}

interface DeployOptions {
  draft: boolean;
  branch?: string;
  title?: string;
}

function sha1(contents: Buffer): string {
  return createHash("sha1").update(contents).digest("hex");
}

function publicUrl(site: NetlifySite): string {
  return site.ssl_url ?? site.url ?? `https://${site.name}.netlify.app`;
}

function encodePath(path: string): string {
  return path.split("/").map((segment) => encodeURIComponent(segment)).join("/");
}

function errorMessage(text: string, fallback: string): string {
  try {
    const parsed = JSON.parse(text) as { message?: string; error?: string };
    return parsed.message ?? parsed.error ?? fallback;
  } catch {
    return fallback;
  }
}

export class NetlifyClient {
  constructor(
    private readonly token: string,
    private readonly baseUrl = DEFAULT_API,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T | null> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Accept", "application/json");
    headers.set("User-Agent", "busterxd");
    if (typeof init.body === "string") headers.set("Content-Type", "application/json");

    const response = await fetchWithRetry(`${this.baseUrl}${path}`, { ...init, headers }, { retry });
    if (response.status === 404) return null;
    const text = await response.text();
    if (!response.ok) {
      throw new ProviderError(errorMessage(text, response.statusText || `HTTP ${response.status}`), response.status);
    }
    return (text ? JSON.parse(text) : null) as T | null;
  }

  async allSites(): Promise<NetlifySite[]> {
    const sites: NetlifySite[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const batch = (await this.request<NetlifySite[]>(`/sites?per_page=100&page=${page}`)) ?? [];
      sites.push(...batch);
      if (batch.length < 100) break;
    }
    return sites;
  }

  async findSite(name: string): Promise<NetlifySite | null> {
    const sites = (await this.request<NetlifySite[]>(`/sites?name=${encodeURIComponent(name)}&per_page=100`)) ?? [];
    return sites.find((site) => site.name === name) ?? null;
  }

  async createSite(name: string): Promise<NetlifySite> {
    const site = await this.request<NetlifySite>("/sites", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    if (!site) throw new ProviderError(`Could not create Netlify site ${name}`);
    return site;
  }

  async siteFiles(siteId: string): Promise<NetlifyFile[]> {
    return (await this.request<NetlifyFile[]>(`/sites/${siteId}/files`)) ?? [];
  }

  async createDeploy(
    siteId: string,
    files: Record<string, string>,
    options: DeployOptions,
  ): Promise<NetlifyDeploy> {
    const query = options.title ? `?title=${encodeURIComponent(options.title)}` : "";
    const body: { files: Record<string, string>; draft: boolean; branch?: string } = {
      files,
      draft: options.draft,
    };
    if (options.branch) body.branch = options.branch;
    const deploy = await this.request<NetlifyDeploy>(`/sites/${siteId}/deploys${query}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (!deploy?.id) throw new ProviderError(`Could not create a deploy for Netlify site ${siteId}`);
    return deploy;
  }

  async uploadFile(deployId: string, path: string, contents: Buffer): Promise<void> {
    const response = await fetchWithRetry(`${this.baseUrl}/deploys/${deployId}/files/${encodePath(path)}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/octet-stream",
        "User-Agent": "busterxd",
      },
      // Node's fetch accepts Buffer bodies; the DOM BodyInit type does not model it.
      body: contents as unknown as BodyInit,
    });
    if (response.ok) return;
    const text = await response.text();
    throw new ProviderError(
      errorMessage(text, response.statusText || `HTTP ${response.status}`),
      response.status,
    );
  }

  async deploy(deployId: string): Promise<NetlifyDeploy | null> {
    return this.request<NetlifyDeploy>(`/deploys/${deployId}`);
  }

  async waitForDeploy(deployId: string): Promise<NetlifyDeploy> {
    const deadline = Date.now() + DEPLOY_TIMEOUT_MS;
    let last: NetlifyDeploy | null = null;
    while (Date.now() < deadline) {
      const current = await this.deploy(deployId);
      if (!current) throw new ProviderError(`Netlify deploy ${deployId} was not found`, 404);
      last = current;
      if (current.state === "ready") return current;
      if (current.state === "error") {
        throw new ProviderError(current.error_message || `Netlify deploy ${deployId} failed`);
      }
      await new Promise((resolve) => setTimeout(resolve, DEPLOY_POLL_MS));
    }
    throw new ProviderError(
      `Timed out waiting for Netlify deploy ${deployId}${last?.state ? ` (last state: ${last.state})` : ""}`,
    );
  }

  async deploys(siteId: string): Promise<NetlifyDeploy[]> {
    return (await this.request<NetlifyDeploy[]>(`/sites/${siteId}/deploys?per_page=100`)) ?? [];
  }

  async restoreDeploy(siteId: string, deployId: string): Promise<void> {
    const restored = await this.request<NetlifyDeploy>(`/sites/${siteId}/deploys/${deployId}/restore`, {
      method: "POST",
    });
    if (!restored) throw new ProviderError(`No Netlify deployment ${deployId} on site ${siteId}`, 404);
  }

  async deleteSite(siteId: string): Promise<void> {
    await this.request(`/sites/${siteId}`, { method: "DELETE" }, false);
  }
}

export class NetlifyProvider implements Provider {
  readonly name = "netlify" as const;
  private readonly client: NetlifyClient;

  constructor(token: string, baseUrl = DEFAULT_API) {
    this.client = new NetlifyClient(token, baseUrl);
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const files = await collectFiles(input.dir, await loadIgnore(input.dir), (contents) => sha1(contents));
    if (files.length === 0) throw new Error(`No files to publish in ${input.dir}`);
    const bytes = files.reduce((total, file) => total + file.size, 0);
    input.onEvent?.({ type: "scan", files: files.length, bytes });

    const draft = input.branch !== "main";
    const manifest: Record<string, string> = {};
    for (const file of files) {
      if (file.path.includes("#") || file.path.includes("?")) {
        throw new Error(`Netlify cannot publish ${file.path}: file names cannot contain # or ?`);
      }
      manifest[file.path] = file.hash;
    }

    let site = await this.client.findSite(input.site);
    const fallbackUrl = `https://${input.site}.netlify.app`;

    if (input.dryRun) {
      const cachedHashes = new Set(
        (site ? await this.client.siteFiles(site.id) : []).map((file) => file.sha),
      );
      const cached = files.filter((file) => cachedHashes.has(file.hash)).length;
      return {
        url: site ? publicUrl(site) : fallbackUrl,
        deploymentId: "",
        files: files.length,
        bytes,
        uploaded: files.length - cached,
        cached,
        dryRun: true,
      };
    }

    if (!site) {
      try {
        site = await this.client.createSite(input.site);
      } catch (error) {
        if (error instanceof ProviderError && (error.status === 400 || error.status === 422)) {
          site = await this.client.findSite(input.site);
        }
        if (!site) throw error;
      }
    }

    const deploy = await this.client.createDeploy(site.id, manifest, {
      draft,
      branch: draft ? input.branch : undefined,
      title: input.message,
    });

    const required = new Set(deploy.required ?? files.map((file) => file.hash));
    const pending = files.filter((file) => required.has(file.hash));
    let done = 0;
    await mapPool(pending, UPLOAD_CONCURRENCY, async (file) => {
      const contents = await readFile(join(input.dir, file.path));
      await this.client.uploadFile(deploy.id, file.path, contents);
      done += 1;
      input.onEvent?.({ type: "upload", done, total: pending.length });
    });

    const ready = await this.client.waitForDeploy(deploy.id);
    const url = draft ? ready.deploy_ssl_url ?? ready.ssl_url ?? ready.url ?? publicUrl(site) : publicUrl(site);
    input.onEvent?.({ type: "deploy", url });

    return {
      url,
      deploymentId: ready.id,
      files: files.length,
      bytes,
      uploaded: pending.length,
      cached: files.length - pending.length,
      dryRun: false,
    };
  }

  async listSites(): Promise<SiteInfo[]> {
    const sites = await this.client.allSites();
    return sites.map((site) => ({ name: site.name, url: publicUrl(site) }));
  }

  async listDeployments(name: string): Promise<DeploymentInfo[]> {
    const site = await this.requireSite(name);
    const url = publicUrl(site);
    return (await this.client.deploys(site.id)).map((deploy) => ({
      id: deploy.id,
      url: deploy.deploy_ssl_url ?? deploy.ssl_url ?? deploy.url ?? url,
      environment: deploy.draft ? "preview" : deploy.branch && deploy.branch !== "main" ? "branch" : "production",
      createdOn: deploy.created_at ?? "",
    }));
  }

  async siteUrl(name: string): Promise<string | null> {
    const site = await this.client.findSite(name);
    return site ? publicUrl(site) : null;
  }

  async rollback(name: string, deployment?: string): Promise<string> {
    const site = await this.requireSite(name);
    const deploys = await this.client.deploys(site.id);
    const target = deployment
      ? deploys.find((item) => item.id === deployment || item.id.startsWith(deployment))
      : deploys.find((item) => item.id !== site.published_deploy?.id && !item.draft && item.state === "ready");
    if (!target) {
      throw new Error(deployment ? `No deployment matching ${deployment}.` : "No earlier deployment to roll back to.");
    }
    await this.client.restoreDeploy(site.id, target.id);
    return publicUrl(site);
  }

  async teardown(name: string): Promise<void> {
    const site = await this.requireSite(name);
    await this.client.deleteSite(site.id);
  }

  private async requireSite(name: string): Promise<NetlifySite> {
    const site = await this.client.findSite(name);
    if (!site) throw new ProviderError(`No Netlify site named ${name}`, 404);
    return site;
  }
}
