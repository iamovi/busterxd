const DEFAULT_API = "https://api.cloudflare.com/client/v4";

export class PagesApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number,
  ) {
    super(message);
    this.name = "PagesApiError";
  }
}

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

export interface Project {
  name: string;
  productionBranch: string;
  url: string | null;
  canonicalDeployment: Deployment | null;
}

export interface Deployment {
  id: string;
  url: string;
  environment: string;
  createdOn: string;
}

export interface UploadAsset {
  key: string;
  value: string;
  metadata: { contentType: string };
  base64: true;
}

function toDeployment(raw: RawDeployment): Deployment {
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
    canonicalDeployment: raw.canonical_deployment ? toDeployment(raw.canonical_deployment) : null,
  };
}

export interface DeploymentOptions {
  branch: string;
  manifest: Record<string, string>;
  commitMessage?: string;
}

export class PagesClient {
  constructor(
    private readonly token: string,
    private readonly accountId: string,
    private readonly baseUrl = DEFAULT_API,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}, token = this.token): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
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
      throw new PagesApiError(detail, response.status, body?.errors?.[0]?.code ?? 0);
    }
    return body.result as T;
  }

  async getProject(name: string): Promise<Project | null> {
    try {
      const raw = await this.request<RawProject>(`/accounts/${this.accountId}/pages/projects/${name}`);
      return toProject(raw);
    } catch (error) {
      if (error instanceof PagesApiError && (error.status === 404 || error.code === 8000007)) return null;
      throw error;
    }
  }

  async createProject(name: string, productionBranch = "main"): Promise<Project> {
    try {
      const raw = await this.request<RawProject>(`/accounts/${this.accountId}/pages/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, production_branch: productionBranch }),
      });
      return toProject(raw);
    } catch (error) {
      if (error instanceof PagesApiError && error.status === 409) {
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
    const raw = await this.request<RawProject[]>(`/accounts/${this.accountId}/pages/projects`);
    return raw.map(toProject);
  }

  async uploadToken(project: string): Promise<string> {
    const raw = await this.request<{ jwt: string }>(`/accounts/${this.accountId}/pages/projects/${project}/upload-token`);
    return raw.jwt;
  }

  async checkMissing(jwt: string, hashes: string[]): Promise<string[]> {
    return this.request<string[]>(
      "/pages/assets/check-missing",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hashes }),
      },
      jwt,
    );
  }

  async uploadAssets(jwt: string, assets: UploadAsset[]): Promise<void> {
    await this.request("/pages/assets/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(assets),
    }, jwt);
  }

  async upsertHashes(jwt: string, hashes: string[]): Promise<void> {
    await this.request("/pages/assets/upsert-hashes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hashes }),
    }, jwt);
  }

  async createDeployment(project: string, options: DeploymentOptions): Promise<Deployment> {
    const form = new FormData();
    form.set("manifest", JSON.stringify(options.manifest));
    form.set("branch", options.branch);
    if (options.commitMessage) form.set("commit_message", options.commitMessage);
    const raw = await this.request<RawDeployment>(`/accounts/${this.accountId}/pages/projects/${project}/deployments`, {
      method: "POST",
      body: form,
    });
    return toDeployment(raw);
  }

  async listDeployments(project: string): Promise<Deployment[]> {
    const raw = await this.request<RawDeployment[]>(
      `/accounts/${this.accountId}/pages/projects/${project}/deployments?per_page=25`,
    );
    return raw.map(toDeployment);
  }

  async rollback(project: string, deploymentId: string): Promise<Deployment> {
    const raw = await this.request<RawDeployment>(
      `/accounts/${this.accountId}/pages/projects/${project}/deployments/${deploymentId}/rollback`,
      { method: "POST" },
    );
    return toDeployment(raw);
  }

  async deleteProject(project: string): Promise<void> {
    await this.request(`/accounts/${this.accountId}/pages/projects/${project}`, { method: "DELETE" });
  }
}
