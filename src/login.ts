import { execFile } from "node:child_process";

const DEVICE_CODE_URL = "https://github.com/login/device/code";
const ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

interface TokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

async function postForm(url: string, body: Record<string, string>, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function requestDeviceCode(clientId: string, scope = "repo", fetchImpl: typeof fetch = fetch): Promise<DeviceCode> {
  const response = await postForm(DEVICE_CODE_URL, { client_id: clientId, scope }, fetchImpl);
  if (!response.ok) throw new Error(`GitHub refused the device code (HTTP ${response.status}).`);
  const body = (await response.json()) as DeviceCodeResponse;
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri,
    expiresIn: body.expires_in,
    interval: body.interval ?? 5,
  };
}

export async function pollForToken(
  clientId: string,
  deviceCode: string,
  options: { interval: number; expiresIn: number; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> },
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = Date.now() + options.expiresIn * 1000;
  let wait = options.interval;

  while (Date.now() < deadline) {
    await sleep(wait * 1000);
    const response = await postForm(ACCESS_TOKEN_URL, { client_id: clientId, device_code: deviceCode, grant_type: GRANT_TYPE }, fetchImpl);
    const body = (await response.json()) as TokenResponse;
    if (body.access_token) return body.access_token;
    if (body.error === "authorization_pending") continue;
    if (body.error === "slow_down") {
      wait += 5;
      continue;
    }
    throw new Error(body.error_description ?? body.error ?? "GitHub sign-in failed.");
  }
  throw new Error("The code expired. Run `busterxd login` again.");
}

export async function githubDeviceLogin(
  clientId: string,
  options: { scope?: string; log?: (line: string) => void; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<string> {
  const log = options.log ?? ((line) => console.log(line));
  const code = await requestDeviceCode(clientId, options.scope ?? "repo", options.fetchImpl);
  log(`Open ${code.verificationUri} and enter: ${code.userCode}`);
  log("Waiting for approval...");
  return pollForToken(clientId, code.deviceCode, {
    interval: code.interval,
    expiresIn: code.expiresIn,
    fetchImpl: options.fetchImpl,
    sleep: options.sleep,
  });
}

export async function ghCliToken(): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("gh", ["auth", "token"], (error, stdout) => {
      const token = stdout?.trim();
      resolve(!error && token ? token : undefined);
    });
  });
}
