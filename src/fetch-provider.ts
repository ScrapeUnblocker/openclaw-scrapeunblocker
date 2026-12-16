import type { OpenClawConfig } from "openclaw/plugin-sdk/plugin-entry";
import { truncateSanitizedExternalContent, wrapExternalContent } from "openclaw/plugin-sdk/security-runtime";
import { isBlockedHostnameOrIp } from "openclaw/plugin-sdk/ssrf-runtime";
import { callApi, describeApiError, type ApiResponse, type CallOptions } from "./client.js";
import { credentialFields, parseCountry, pluginConfig, resolveApiKey, type WebFetchProvider } from "./config.js";
import {
  API_KEY_ENV_VARS,
  DOCS_URL,
  missingKeyMessage,
  PLUGIN_ID,
  PROVIDER_ID,
  PROVIDER_LABEL,
  SIGNUP_URL,
} from "./constants.js";
import { markdownToText, titleOf } from "./markdown.js";

const DEFAULT_TIMEOUT_SECONDS = 120;
const DEFAULT_MAX_CHARS = 50_000;

export type PageFn = (
  apiKey: string,
  params: Record<string, string>,
  options: CallOptions,
) => Promise<ApiResponse>;

const getPage: PageFn = async (apiKey, params, options) =>
  await callApi("/getPageSource", params, apiKey, options);

/** Why a URL must not be sent to the API, or undefined when it is a public http(s) address. */
export function targetProblem(value: string): string | undefined {
  const url = URL.parse(value);
  if (!url || !/^https?:$/.test(url.protocol)) return "url must be an absolute http or https URL.";
  if (isBlockedHostnameOrIp(url.hostname)) {
    return `${url.hostname} is a private or internal host, which ScrapeUnblocker cannot reach.`;
  }
  return undefined;
}

/**
 * The page the user asked for, when OpenClaw passes on the address of a block page instead.
 * Walmart redirects a visitor it refuses to /blocked?url=<base64 of the path>, and OpenClaw can
 * hand the provider the address after redirects.
 */
export function wantedUrl(value: string): string {
  const url = URL.parse(value);
  const encoded = url?.searchParams.get("url");
  if (!url || !encoded || url.pathname !== "/blocked" || !/(?:^|\.)walmart\.(?:com|ca)$/.test(url.hostname)) {
    return value;
  }
  const path = Buffer.from(encoded, "base64").toString("utf8");
  return /^\/[^/\\]/.test(path) || path === "/" ? new URL(path, url.origin).href : value;
}

function positive(...candidates: unknown[]): number | undefined {
  return candidates.find(
    (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0,
  );
}

/**
 * Fetch one page as Markdown or text.
 *
 * Every failure is thrown: OpenClaw reads a returned object without `text` as an empty page
 * that loaded successfully.
 */
export async function executeFetch(
  config: OpenClawConfig | undefined,
  args: Record<string, unknown>,
  context: { signal?: AbortSignal; sourceMaxChars?: number } = {},
  fetchPage: PageFn = getPage,
): Promise<Record<string, unknown>> {
  const { signal, sourceMaxChars } = context;
  const url = wantedUrl(typeof args.url === "string" ? args.url.trim() : "");
  const problem = targetProblem(url);
  if (problem) throw new Error(problem);
  const apiKey = resolveApiKey(config, "webFetch");
  if (!apiKey) throw new Error(missingKeyMessage("web_fetch"));

  const own = pluginConfig(config).webFetch;
  const country = parseCountry(own?.country);
  if (country === null) {
    throw new Error(`plugins.entries.${PLUGIN_ID}.config.webFetch.country must be a two-letter country code.`);
  }
  const response = await fetchPage(
    apiKey,
    {
      url,
      markdown: "true",
      ...(own?.mainContentOnly === false ? { main_content_only: "false" } : {}),
      ...(country ? { proxy_country: country } : {}),
    },
    {
      timeoutSeconds: Math.min(Math.max(positive(own?.timeoutSeconds) ?? DEFAULT_TIMEOUT_SECONDS, 10), 300),
      ...(signal ? { signal } : {}),
    },
  );
  signal?.throwIfAborted();

  const originStatus = Number(response.headers.get("x-origin-status")) || 0;
  if (originStatus >= 400) {
    throw new Error(`The site answered HTTP ${originStatus} for ${url}. Retrying will not change this; check the URL.`);
  }
  if (response.status !== 200) {
    throw new Error(describeApiError(response.status, response.headers, response.text));
  }
  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (contentType && !contentType.startsWith("text/") && !/[/+](?:json|xml)$/.test(contentType)) {
    throw new Error(`${url} is a file (${contentType}), not a web page. ScrapeUnblocker does not turn files into text.`);
  }
  if (!response.text.trim()) throw new Error(`ScrapeUnblocker returned no content for ${url}.`);

  const extractMode = args.extractMode === "text" ? "text" : "markdown";
  const content = extractMode === "text" ? markdownToText(response.text) : response.text;
  const title = titleOf(response.text);
  const page = {
    url,
    finalUrl: URL.parse(response.headers.get("x-destination-url") ?? "")?.href ?? url,
    status: 200,
    extractor: PROVIDER_ID,
    extractMode,
    rawLength: content.length,
    ...(title ? { title } : {}),
  };
  if (sourceMaxChars !== undefined) {
    // web_fetch asks for the unwrapped source: it wraps, shortens and saves the full text itself.
    const body = content.slice(0, sourceMaxChars);
    return { ...page, text: body, truncated: body.length < content.length };
  }
  const maxChars = Math.min(
    positive(args.maxChars) ?? DEFAULT_MAX_CHARS,
    positive(config?.tools?.web?.fetch?.maxCharsCap) ?? DEFAULT_MAX_CHARS,
  );
  const bounded = truncateSanitizedExternalContent(content, Math.floor(maxChars));
  const wrapped = wrapExternalContent(bounded.text, { source: "web_fetch", includeWarning: false });
  return {
    ...page,
    ...(title ? { title: wrapExternalContent(title, { source: "web_fetch", includeWarning: false }) } : {}),
    externalContent: { untrusted: true, source: "web_fetch", provider: PROVIDER_ID, wrapped: true },
    text: wrapped,
    length: wrapped.length,
    truncated: bounded.truncated,
  };
}

export function createScrapeUnblockerWebFetchProvider(): WebFetchProvider {
  return {
    id: PROVIDER_ID,
    label: PROVIDER_LABEL,
    hint: "Pages rendered in a real browser, as clean Markdown",
    credentialLabel: "ScrapeUnblocker API key",
    envVars: API_KEY_ENV_VARS,
    placeholder: "your-api-key",
    signupUrl: SIGNUP_URL,
    docsUrl: DOCS_URL,
    autoDetectOrder: 75,
    ...credentialFields("webFetch"),
    createTool: ({ config }) => ({
      description: "Read a web page as Markdown or text through ScrapeUnblocker.",
      parameters: {},
      execute: async (args, context) => {
        context?.signal?.throwIfAborted();
        return await executeFetch(config, args, context);
      },
    }),
  };
}
