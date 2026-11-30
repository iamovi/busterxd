export type ProviderName = "pages" | "github" | "netlify";

export const PROVIDERS: ProviderName[] = ["pages", "github", "netlify"];

export type PublishEvent =
  | { type: "scan"; files: number; bytes: number }
  | { type: "upload"; done: number; total: number }
  | { type: "deploy"; url: string };

export interface PublishInput {
  dir: string;
  site: string;
  branch: string;
  message?: string;
  dryRun: boolean;
  onEvent?: (event: PublishEvent) => void;
}

export interface PublishResult {
  url: string;
  /** Host assigned by the provider; differs from the site name when that name is taken. */
  subdomain?: string | null;
  deploymentId: string;
  files: number;
  bytes: number;
  uploaded: number;
  cached: number;
  dryRun: boolean;
}

export interface SiteInfo {
  name: string;
  url: string | null;
}

export interface DeploymentInfo {
  id: string;
  url: string;
  environment: string;
  createdOn: string;
}

export interface Provider {
  readonly name: ProviderName;
  publish(input: PublishInput): Promise<PublishResult>;
  listSites(): Promise<SiteInfo[]>;
  listDeployments(site: string): Promise<DeploymentInfo[]>;
  siteUrl(site: string): Promise<string | null>;
  rollback(site: string, deployment?: string): Promise<string>;
  teardown(site: string): Promise<void>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly code = 0,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
