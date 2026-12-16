// HTTP client for the ScrapeUnblocker API (`POST /serpApi`, `POST /getPageSource`).
// Both endpoints take their parameters in the query string.
import { setTimeout as sleep } from "node:timers/promises";
import { fetchWithSsrFGuard } from "openclaw/plugin-sdk/ssrf-runtime";
import { API_BASE_URL, API_KEY_ENV_VARS, SIGNUP_URL, userAgent } from "./constants.js";

const ERROR_TEXT_MAX_CHARS = 300;
// A 429 means the plan's concurrent requests are all in use: wait once, then try again.
const RATE_LIMIT_RETRY_MS = 3_000;

export type CallOptions = { timeoutSeconds: number; signal?: AbortSignal };
export type ApiResponse = { status: number; headers: Headers; text: string };
export type Transport = (
  path: string,
  params: Record<string, string>,
  apiKey: string,
  options: CallOptions,
) => Promise<ApiResponse>;

/** An API error with a message safe to show the agent. It never contains the API key. */
export class ScrapeUnblockerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ScrapeUnblockerError";
  }
}

/** One HTTP call through OpenClaw's guarded fetch. */
export const sendRequest: Transport = async (path, params, apiKey, options) => {
  const { response, release } = await fetchWithSsrFGuard({
    url: `${API_BASE_URL}${path}?${new URLSearchParams(params)}`,
    timeoutMs: options.timeoutSeconds * 1000,
    ...(options.signal ? { signal: options.signal } : {}),
    requireHttps: true,
    // Our own fixed host, so the operator's HTTP(S) proxy may carry the request when there is one.
    mode: "trusted_env_proxy",
    maxRedirects: 0,
    capture: { sensitiveRequestHeaderNames: ["x-scrapeunblocker-key"] },
    init: {
      method: "POST",
      headers: { "X-ScrapeUnblocker-Key": apiKey, "User-Agent": userAgent() },
    },
  });
  try {
    return { status: response.status, headers: response.headers, text: await response.text() };
  } finally {
    await release();
  }
};

// `X-SU-Error-Code` on a 403: URLs the API does not fetch at all, so retrying will not help.
const REFUSED_TARGETS: Record<string, string> = {
  restricted_target: "a login, authentication or payment page",
  government_target: "a government site",
  secret_file_target: "a secret or server configuration file",
  ip_target: "a bare IP address rather than a domain name",
  crawler_only_target: "a URL the site serves only to the search-engine crawlers it verifies",
};

const ACCOUNT_ERROR = /missing x-scrapeunblocker-key|no valid subscription|quota exceeded|sign up/i;

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > ERROR_TEXT_MAX_CHARS ? `${flat.slice(0, ERROR_TEXT_MAX_CHARS)}...` : flat;
}

/**
 * Turn a failed API response into a message the agent (and the user) can act on.
 * The API's own text is kept where it already says what to do (missing key, quota, country).
 */
export function describeApiError(status: number, headers: Headers, rawBody: string): string {
  const body = clip(rawBody);
  const errorCode = (headers.get("x-su-error-code") ?? "").trim().toLowerCase();
  const refused = REFUSED_TARGETS[errorCode];
  if ([400, 401, 402].includes(status) && ACCOUNT_ERROR.test(body)) {
    return `ScrapeUnblocker did not accept the API key (${status}). ${body}`;
  }
  if (status === 400 && /cannot be resolved/i.test(body)) {
    return "The site's domain name does not resolve (400). Check the URL.";
  }
  if (status === 401) {
    return `ScrapeUnblocker rejected the API key (401). Check ${API_KEY_ENV_VARS[0]}; get a key at ${SIGNUP_URL}`;
  }
  if (status === 402) {
    return `ScrapeUnblocker plan limit reached (402). ${body}`.trim();
  }
  if (status === 403 && errorCode === "key_suspended") {
    return "The ScrapeUnblocker API key is suspended (403). Contact support@scrapeunblocker.com.";
  }
  if (status === 403 && refused) {
    return `ScrapeUnblocker does not fetch ${refused} (403 ${errorCode}, not billed). Retrying will not change this.`;
  }
  if (status === 403) {
    return "The site refused the page this time (403, not billed). Trying again later may work.";
  }
  if (status === 429) {
    return "ScrapeUnblocker's concurrent request limit for this plan is in use (429). Try again when the other requests finish.";
  }
  if (status === 523) {
    return "The site did not answer (523, not billed). It may be down; try again later.";
  }
  const detail = body ? `: ${body}` : "";
  return status >= 500
    ? `ScrapeUnblocker could not complete the request (${status}, not billed)${detail}. Try again.`
    : `ScrapeUnblocker API error ${status}${detail}`;
}

function isTimeout(error: unknown): boolean {
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" || name === "AbortError";
}

/** Send a request within `timeoutSeconds` overall, retrying once when the plan's concurrency is full. */
export async function callApi(
  path: string,
  params: Record<string, string>,
  apiKey: string,
  options: CallOptions,
  send: Transport = sendRequest,
  retryDelayMs: number = RATE_LIMIT_RETRY_MS,
): Promise<ApiResponse> {
  const deadline = Date.now() + options.timeoutSeconds * 1000;
  const attempt = async (): Promise<ApiResponse> => {
    const remaining = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
    try {
      return await send(path, params, apiKey, { ...options, timeoutSeconds: remaining });
    } catch (error) {
      options.signal?.throwIfAborted();
      if (isTimeout(error)) {
        throw new ScrapeUnblockerError(
          `ScrapeUnblocker did not finish within ${options.timeoutSeconds} s. Try again.`,
          504,
        );
      }
      throw error;
    }
  };
  const first = await attempt();
  if (first.status !== 429 || deadline - Date.now() <= retryDelayMs + 5_000) {
    return first;
  }
  await sleep(retryDelayMs, undefined, options.signal ? { signal: options.signal } : undefined);
  return await attempt();
}
