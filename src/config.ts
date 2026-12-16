import type { OpenClawConfig, OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { normalizeResolvedSecretInputString, normalizeSecretInput } from "openclaw/plugin-sdk/secret-input";
import { API_KEY_ENV_VARS, FETCH_CREDENTIAL_PATH, PLUGIN_ID, PROVIDER_ID, SEARCH_CREDENTIAL_PATH } from "./constants.js";

export type WebSearchProvider = Parameters<OpenClawPluginApi["registerWebSearchProvider"]>[0];
export type WebFetchProvider = Parameters<OpenClawPluginApi["registerWebFetchProvider"]>[0];
export type ToolName = "webSearch" | "webFetch";

export type PluginConfig = {
  webSearch?: { apiKey?: unknown; country?: unknown; language?: unknown; fullUrls?: unknown };
  webFetch?: { apiKey?: unknown; country?: unknown; mainContentOnly?: unknown; timeoutSeconds?: unknown };
};

const CREDENTIAL_PATHS: Record<ToolName, string> = {
  webSearch: SEARCH_CREDENTIAL_PATH,
  webFetch: FETCH_CREDENTIAL_PATH,
};

export function pluginConfig(config: OpenClawConfig | undefined): PluginConfig {
  return (config?.plugins?.entries?.[PLUGIN_ID]?.config ?? {}) as PluginConfig;
}

/** One key serves both tools: the tool's own key, then the other tool's, then the environment. */
export function resolveApiKey(config: OpenClawConfig | undefined, tool: ToolName): string | undefined {
  const own = pluginConfig(config);
  const other: ToolName = tool === "webSearch" ? "webFetch" : "webSearch";
  for (const name of [tool, other]) {
    const value = own[name]?.apiKey;
    if (value === undefined) continue;
    const key = normalizeSecretInput(normalizeResolvedSecretInputString({ value, path: CREDENTIAL_PATHS[name] }));
    if (key) return key;
  }
  return API_KEY_ENV_VARS.map((name) => normalizeSecretInput(process.env[name])).find(Boolean);
}

/** An upper-cased two-letter country code; undefined for "any country"; null when it is not a code. */
export function parseCountry(value: unknown): string | undefined | null {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  if (code === "" || code === "ALL") return undefined;
  if (code === "UK") return "GB";
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

function child(target: object, key: string): Record<string, unknown> {
  const record = target as Record<string, unknown>;
  const current = record[key];
  if (current && typeof current === "object" && !Array.isArray(current)) {
    return current as Record<string, unknown>;
  }
  const created: Record<string, unknown> = {};
  record[key] = created;
  return created;
}

/** Turn the plugin on when the user picks it as a provider, unless their plugin policy forbids it. */
export function enablePlugin(config: OpenClawConfig): OpenClawConfig {
  const plugins = config.plugins;
  const blocked =
    plugins?.enabled === false ||
    plugins?.deny?.includes(PLUGIN_ID) ||
    (plugins?.allow?.length && !plugins.allow.includes(PLUGIN_ID));
  if (blocked) return config;
  return {
    ...config,
    plugins: {
      ...plugins,
      entries: { ...plugins?.entries, [PLUGIN_ID]: { ...plugins?.entries?.[PLUGIN_ID], enabled: true } },
    },
  };
}

/** The credential fields OpenClaw's setup screens use; the same for both providers. */
export function credentialFields(tool: ToolName) {
  const other: ToolName = tool === "webSearch" ? "webFetch" : "webSearch";
  return {
    credentialPath: CREDENTIAL_PATHS[tool],
    inactiveSecretPaths: [CREDENTIAL_PATHS[tool]],
    getCredentialValue: (toolConfig?: Record<string, unknown>): unknown =>
      (toolConfig?.[PROVIDER_ID] as { apiKey?: unknown } | undefined)?.apiKey,
    setCredentialValue: (target: Record<string, unknown>, value: unknown): void => {
      child(target, PROVIDER_ID).apiKey = value;
    },
    getConfiguredCredentialValue: (config?: OpenClawConfig): unknown => pluginConfig(config)[tool]?.apiKey,
    getConfiguredCredentialFallback: (config?: OpenClawConfig) => {
      const value = pluginConfig(config)[other]?.apiKey;
      return value === undefined ? undefined : { path: CREDENTIAL_PATHS[other], value };
    },
    setConfiguredCredentialValue: (target: OpenClawConfig, value: unknown): void => {
      const entry = child(child(child(target, "plugins"), "entries"), PLUGIN_ID);
      child(child(entry, "config"), tool).apiKey = value;
    },
    applySelectionConfig: enablePlugin,
  };
}
