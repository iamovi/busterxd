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

const DEFAULT_API = "https://api.github.com";
const BLOB_CONCURRENCY = 8;
const BRANCH = "main";
const TOPIC = "busterxd";

interface GithubUser {
  login: string;
}

interface GithubRepo {
  name: string;
  private: boolean;
  html_url: string;
}

interface GithubRef {
  object: { sha: string };
}

interface GithubCommit {
  sha: string;
  commit: { message: string; committer: { date: string } | null };
}

interface GithubPage {
  html_url: string;
}

interface SearchResult {
  items: Array<{ name: string }>;
}

export class GithubClient {
  constructor(
    private readonly token: string,
    private readonly baseUrl = DEFAULT_API,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T | null> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("X-GitHub-Api-Version", "2022-11-28");
    headers.set("User-Agent", "busterxd");
    if (init.body) headers.set("Content-Type", "application/json");

    const response = await fetchWithRetry(`${this.baseUrl}${path}`, { ...init, headers }, { retry });
    if (response.status === 404) return null;
    const text = await response.text();
    if (!response.ok) {
      let message = response.statusText || `HTTP ${response.status}`;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? message;
      } catch {
        // non-JSON error body
      }
      throw new ProviderError(message, response.status);
    }
    return (text ? JSON.parse(text) : null) as T | null;
  }

  async whoAmI(): Promise<string> {
    const user = await this.request<GithubUser>("/user");
    if (!user?.login) throw new ProviderError("Could not read the GitHub account for this token", 401);
    return user.login;
  }

  async repo(owner: string, name: string): Promise<GithubRepo | null> {
    return this.request<GithubRepo>(`/repos/${owner}/${name}`);
  }

  async createRepo(name: string): Promise<GithubRepo> {
    const repo = await this.request<GithubRepo>("/user/repos", {
      method: "POST",
      body: JSON.stringify({
        name,
        private: false,
        auto_init: false,
        description: "Static site published with busterxd",
        topics: [TOPIC],
      }),
    });
    if (!repo) throw new ProviderError(`Could not create repository ${name}`);
    return repo;
  }

  async headSha(owner: string, name: string, branch = BRANCH): Promise<string | null> {
    const ref = await this.request<GithubRef>(`/repos/${owner}/${name}/git/ref/heads/${branch}`);
    return ref?.object.sha ?? null;
  }

  async createBlob(owner: string, name: string, content: string): Promise<string> {
    const blob = await this.request<{ sha: string }>(`/repos/${owner}/${name}/git/blobs`, {
      method: "POST",
      body: JSON.stringify({ content, encoding: "base64" }),
    });
    if (!blob?.sha) throw new ProviderError(`Could not upload blob to ${owner}/${name}`);
    return blob.sha;
  }

  async createTree(
    owner: string,
    name: string,
    tree: Array<{ path: string; mode: string; type: string; sha: string }>,
  ): Promise<string> {
    const created = await this.request<{ sha: string }>(`/repos/${owner}/${name}/git/trees`, {
      method: "POST",
      body: JSON.stringify({ tree }),
    });
    if (!created?.sha) throw new ProviderError(`Could not create tree for ${owner}/${name}`);
    return created.sha;
  }

  async createCommit(
    owner: string,
    name: string,
    message: string,
    tree: string,
    parents: string[],
  ): Promise<string> {
    const commit = await this.request<{ sha: string }>(`/repos/${owner}/${name}/git/commits`, {
      method: "POST",
      body: JSON.stringify({ message, tree, parents }),
    });
    if (!commit?.sha) throw new ProviderError(`Could not create commit for ${owner}/${name}`);
    return commit.sha;
  }

  async createRef(owner: string, name: string, branch: string, sha: string): Promise<void> {
    await this.request(`/repos/${owner}/${name}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }),
    });
  }

  async updateRef(owner: string, name: string, branch: string, sha: string): Promise<void> {
    await this.request(`/repos/${owner}/${name}/git/refs/heads/${branch}`, {
      method: "PATCH",
      body: JSON.stringify({ sha, force: true }),
    });
  }

  async pages(owner: string, name: string): Promise<GithubPage | null> {
    return this.request<GithubPage>(`/repos/${owner}/${name}/pages`);
  }

  async createPages(owner: string, name: string, branch = BRANCH): Promise<GithubPage> {
    const page = await this.request<GithubPage>(`/repos/${owner}/${name}/pages`, {
      method: "POST",
      body: JSON.stringify({ source: { branch, path: "/" } }),
    });
    if (!page) throw new ProviderError(`Could not enable GitHub Pages for ${owner}/${name}`);
    return page;
  }

  async updatePages(owner: string, name: string, branch = BRANCH): Promise<GithubPage> {
    const page = await this.request<GithubPage>(`/repos/${owner}/${name}/pages`, {
      method: "PUT",
      body: JSON.stringify({ source: { branch, path: "/" } }),
    });
    if (!page) throw new ProviderError(`Could not update GitHub Pages for ${owner}/${name}`);
    return page;
  }

  async listCommits(owner: string, name: string, branch = BRANCH): Promise<GithubCommit[]> {
    const commits = await this.request<GithubCommit[]>(`/repos/${owner}/${name}/commits?sha=${branch}&per_page=25`);
    return commits ?? [];
  }

  async deleteRepo(owner: string, name: string): Promise<void> {
    await this.request(`/repos/${owner}/${name}`, { method: "DELETE" }, false);
  }

  async searchSites(owner: string): Promise<string[]> {
    const result = await this.request<SearchResult>(
      `/search/repositories?q=${encodeURIComponent(`user:${owner} topic:${TOPIC}`)}&per_page=100`,
    );
    return (result?.items ?? []).map((item) => item.name);
  }
}

export class GithubProvider implements Provider {
  readonly name = "github" as const;
  private readonly client: GithubClient;
  private resolvedOwner: string | null = null;

  constructor(
    token: string,
    private readonly configuredOwner?: string,
    baseUrl = DEFAULT_API,
  ) {
    this.client = new GithubClient(token, baseUrl);
  }

  async account(): Promise<string> {
    if (this.configuredOwner) return this.configuredOwner;
    this.resolvedOwner ??= await this.client.whoAmI();
    return this.resolvedOwner;
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    if (input.branch !== BRANCH) {
      throw new Error("The github provider publishes to main only; preview branches are not supported");
    }
    const owner = await this.account();
    const files = await collectFiles(input.dir, await loadIgnore(input.dir));
    if (files.length === 0) throw new Error(`No files to publish in ${input.dir}`);
    const bytes = files.reduce((total, file) => total + file.size, 0);
    input.onEvent?.({ type: "scan", files: files.length, bytes });

    const url = `https://${owner}.github.io/${input.site}/`;
    if (input.dryRun) {
      return { url, deploymentId: "", files: files.length, bytes, uploaded: files.length, cached: 0, dryRun: true };
    }

    if (!(await this.client.repo(owner, input.site))) {
      try {
        await this.client.createRepo(input.site);
      } catch (error) {
        if (!(error instanceof ProviderError && error.status === 422)) throw error;
      }
    }

    const shas = new Map<string, string>();
    let done = 0;
    const blobs = await mapPool(files, BLOB_CONCURRENCY, async (file) => {
      let sha = shas.get(file.hash);
      if (!sha) {
        sha = await this.client.createBlob(owner, input.site, (await readFile(join(input.dir, file.path))).toString("base64"));
        shas.set(file.hash, sha);
      }
      done += 1;
      input.onEvent?.({ type: "upload", done, total: files.length });
      return { path: file.path, mode: "100644", type: "blob", sha };
    });

    const tree = await this.client.createTree(owner, input.site, blobs);
    const head = await this.client.headSha(owner, input.site);
    const commit = await this.client.createCommit(
      owner,
      input.site,
      input.message ?? `Publish ${files.length} files with busterxd`,
      tree,
      head ? [head] : [],
    );
    if (head) await this.client.updateRef(owner, input.site, BRANCH, commit);
    else await this.client.createRef(owner, input.site, BRANCH, commit);

    const pageUrl = await this.enablePages(owner, input.site);
    input.onEvent?.({ type: "deploy", url: pageUrl });

    return {
      url: pageUrl,
      deploymentId: commit,
      files: files.length,
      bytes,
      uploaded: files.length,
      cached: 0,
      dryRun: false,
    };
  }

  private async enablePages(owner: string, site: string): Promise<string> {
    const existing = await this.client.pages(owner, site);
    if (existing) {
      const updated = await this.client.updatePages(owner, site);
      return updated.html_url;
    }
    return (await this.client.createPages(owner, site)).html_url;
  }

  async listSites(): Promise<SiteInfo[]> {
    const owner = await this.account();
    const names = await this.client.searchSites(owner);
    return names.map((name) => ({ name, url: `https://${owner}.github.io/${name}/` }));
  }

  async listDeployments(site: string): Promise<DeploymentInfo[]> {
    const owner = await this.account();
    const url = (await this.client.pages(owner, site))?.html_url ?? `https://${owner}.github.io/${site}/`;
    return (await this.client.listCommits(owner, site)).map((commit) => ({
      id: commit.sha,
      url,
      environment: "production",
      createdOn: commit.commit.committer?.date ?? "",
    }));
  }

  async siteUrl(site: string): Promise<string | null> {
    const owner = await this.account();
    return (await this.client.pages(owner, site))?.html_url ?? null;
  }

  async rollback(site: string, deployment?: string): Promise<string> {
    const owner = await this.account();
    const commits = await this.client.listCommits(owner, site);
    const target = deployment
      ? commits.find((commit) => commit.sha === deployment || commit.sha.startsWith(deployment))
      : commits[1];
    if (!target) throw new Error("No earlier deployment to roll back to.");
    await this.client.updateRef(owner, site, BRANCH, target.sha);
    return (await this.client.pages(owner, site))?.html_url ?? `https://${owner}.github.io/${site}/`;
  }

  async teardown(site: string): Promise<void> {
    const owner = await this.account();
    await this.client.deleteRepo(owner, site);
  }
}
