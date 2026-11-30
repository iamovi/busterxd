const ATTEMPTS = 3;
const BASE_DELAY_MS = 300;

export interface RetryOptions {
  attempts?: number;
  retry?: boolean;
}

export async function fetchWithRetry(url: string, init: RequestInit, options: RetryOptions = {}): Promise<Response> {
  const attempts = options.retry === false ? 1 : (options.attempts ?? ATTEMPTS);
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetch(url, init);
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, BASE_DELAY_MS * attempt));
    }
  }

  throw lastError;
}

export function describeNetworkError(error: unknown): string | null {
  if (!(error instanceof Error) || error.message !== "fetch failed") return null;
  const cause = (error as { cause?: unknown }).cause;
  if (!(cause instanceof Error)) return null;
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" ? `${cause.message} (${code})` : cause.message;
}
