// Claude Code provider.
// Source: /tmp/opencode/openusage/Sources/OpenUsage/Providers/Claude

import type { CredentialState, HttpResponse, Provider, ProviderContext, UsageWindow } from "../types.js";
import type { CredentialSource } from "../types.js";
import type { Config } from "../types.js";
import { spawnSync } from "node:child_process";
import { httpRequest, toNumber, clampPercent, parseResetTime, toIso } from "../util.js";
import { readJsonIfPresent, readTextIfPresent, safeUpdateCredentialJson } from "../credentials.js";

const TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const SCOPE = "user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload";
const BETA = "oauth-2025-04-20";
const KEYCHAIN_BIN = "/usr/bin/security";
const KEYCHAIN_SERVICE = "Claude Code-credentials";

export interface SecurityCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type SecurityCommandRunner = (args: readonly string[]) => SecurityCommandResult;

const defaultSecurityCommandRunner: SecurityCommandRunner = (args) => {
  const result = spawnSync(KEYCHAIN_BIN, [...args], {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
};

interface ClaudeCredentials {
  claudeAiOauth?: {
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number;
    subscriptionType?: string;
    rateLimitTier?: string;
    scopes?: string[];
    refreshTokenExpiresAt?: number;
    access_token?: string;
    refresh_token?: string;
    expires_at?: number;
    subscription_type?: string;
    rate_limit_tier?: string;
    scope?: string[];
  };
  [k: string]: unknown;
}

export const claudeProvider: Provider = {
  id: "claude",
  displayName: "Claude Code",

  loadCredentials(config: Config): CredentialState | null {
    // Claude Code stores subscription OAuth credentials in the macOS Keychain.
    // Prefer it to the file because an old file can remain after macOS migration.
    if (process.platform === "darwin") {
      const keychain = loadClaudeKeychainCredentials();
      if (keychain) return keychain;
    }

    const path = `${config.claudeAuthDir}/.credentials.json`;
    const creds = readJsonIfPresent(path) as ClaudeCredentials | null;
    const file = stateFromClaudeCredentials(creds, { type: "file", path });
    if (file) return file;

    // Env-sourced credential is only a fallback: never persisted or refreshed,
    // never logged.
    const envToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    if (envToken && envToken.length > 0) {
      return {
        provider: "claude",
        source: { type: "env" },
        claudeOauth: { accessToken: envToken },
      };
    }
    return null;
  },

  needsRefresh(cred: CredentialState): boolean {
    const expiresAt = cred.claudeOauth?.expiresAt;
    // No reliable expiry info: never force a proactive refresh. A 401 triggers it.
    if (expiresAt === undefined) return false;
    return expiresAt - Date.now() <= 5 * 60 * 1000;
  },

  async refresh(cred: CredentialState, ctx: ProviderContext): Promise<CredentialState> {
    if (cred.source.type === "env") {
      throw new Error("claude: env credential cannot be refreshed");
    }
    const path = cred.source.path;
    if (!path && cred.source.type !== "keychain") throw new Error("claude: missing credential path");
    const refreshToken = cred.claudeOauth?.refreshToken;
    if (!refreshToken) throw new Error("claude: no refresh token available");
    if (cred.source.type === "keychain") {
      throw new Error("claude: keychain credential refresh is unavailable; re-authenticate with Claude Code");
    }

    const beforeText = path ? readTextIfPresent(path) : null;
    const fetchImpl = ctx.fetchImpl ?? fetch;
    const resp = await httpRequest(
      fetchImpl,
      TOKEN_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: CLIENT_ID, scope: SCOPE }),
      },
      ctx.config.requestTimeoutMs,
    );
    if (!resp.ok) {
      const err = (resp.json as any)?.error;
      if (err === "invalid_grant") throw new Error("claude: session expired (invalid grant)");
      throw new Error(`claude: token refresh failed (status ${resp.status})`);
    }
    const data = resp.json as any;
    // The OAuth token endpoint returns snake_case; only the local file is camelCase.
    const accessToken = data.access_token;
    if (typeof accessToken !== "string" || accessToken.length === 0) {
      throw new Error("claude: token refresh returned no access_token");
    }
    const expiresIn = toNumber(data.expires_in);
    const expiresAt = expiresIn !== undefined ? Date.now() + expiresIn * 1000 : cred.claudeOauth?.expiresAt;
    if (path) {
      const updated = mergeOauth(beforeText, {
        accessToken,
        refreshToken: data.refresh_token,
        expiresAt,
      });
      const result = safeUpdateCredentialJson(path, () => updated, beforeText);
      if (!result.written) {
        // Rotated token was NOT persisted: fail so the next poll reloads the file
        // rather than proceeding with an in-memory token the store doesn't have.
        throw new Error("claude: credential file changed concurrently, aborting refresh");
      }
    }
    return {
      ...cred,
      claudeOauth: {
        ...cred.claudeOauth,
        accessToken,
        refreshToken: data.refresh_token ?? cred.claudeOauth?.refreshToken,
        expiresAt,
      },
    };
  },

  async fetchUsage(cred: CredentialState, ctx: ProviderContext): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cred.claudeOauth?.accessToken ?? ""}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "anthropic-beta": BETA,
      "User-Agent": "claude-code/2.1.69",
    };
    const fetchImpl = ctx.fetchImpl ?? fetch;
    return httpRequest(fetchImpl, USAGE_URL, { method: "GET", headers }, ctx.config.requestTimeoutMs);
  },

  mapUsage(resp: HttpResponse, cred: CredentialState): { plan?: string | null; windows: UsageWindow[]; extra?: Record<string, unknown> | null } {
    const body = (resp.json ?? {}) as any;
    const windows: UsageWindow[] = [];

    if (body.five_hour) {
      windows.push(meterWindow("Session", body.five_hour, resp));
    }
    if (body.seven_day) {
      windows.push(meterWindow("Weekly", body.seven_day, resp));
    }
    if (body.seven_day_sonnet) {
      windows.push(meterWindow("Sonnet", body.seven_day_sonnet, resp));
    }
    if (Array.isArray(body.limits)) {
      for (const limit of body.limits) {
        if (limit?.kind !== "weekly_scoped") continue;
        const name = limit.scope?.model?.display_name ?? "Model";
        windows.push(meterWindow(name, limit, resp));
      }
    }

    const extra: Record<string, unknown> = {};
    const eu = body.extra_usage;
    if (eu && eu.is_enabled) {
      const usedCents = toNumber(eu.used_credits) ?? 0;
      const limitCents = toNumber(eu.monthly_limit) ?? 0;
      windows.push({ label: "Extra Usage", used: usedCents / 100, limit: limitCents / 100, unit: "dollars" });
      extra.extraUsage = { usedCents, limitCents };
    }

    let plan: string | null = null;
    const subType = cred.claudeOauth?.subscriptionType;
    if (subType) {
      const tier = cred.claudeOauth?.rateLimitTier ? ` ${cred.claudeOauth.rateLimitTier}` : "";
      plan = `${titleCase(subType)}${tier}`;
    }

    return { plan, windows, extra: Object.keys(extra).length ? extra : null };
  },
};

export interface ClaudeKeychainOptions {
  account?: string;
  service?: string;
  platform?: NodeJS.Platform;
  run?: SecurityCommandRunner;
}

// Reads Claude Code's generic-password item without a shell. This is exported
// so Linux tests can exercise the macOS path with a fake command runner.
export function loadClaudeKeychainCredentials(options: ClaudeKeychainOptions = {}): CredentialState | null {
  if ((options.platform ?? process.platform) !== "darwin") return null;

  const service = options.service ?? KEYCHAIN_SERVICE;
  const account = options.account ?? process.env.USER ?? "";
  const commands: string[][] = [];
  if (account) commands.push(["find-generic-password", "-a", account, "-s", service, "-w"]);
  commands.push(["find-generic-password", "-s", service, "-w"]);

  const run = options.run ?? defaultSecurityCommandRunner;
  for (const args of commands) {
    const result = run(args);
    if (result.status === 44) continue; // security: item not found
    if (result.status !== 0) {
      throw new Error(`claude: keychain lookup failed (status ${result.status ?? "unknown"})`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout.trim());
    } catch {
      throw new Error("claude: keychain credential is not valid JSON");
    }
    const source: CredentialSource = {
      type: "keychain",
      service,
      account: args.includes("-a") ? account : undefined,
      keychainScope: args.includes("-a") ? "current-user" : "legacy",
    };
    const credentials = stateFromClaudeCredentials(parsed, source);
    if (!credentials) continue;
    return credentials;
  }
  return null;
}

function stateFromClaudeCredentials(creds: unknown, source: CredentialSource): CredentialState | null {
  const oauth = (creds as ClaudeCredentials | null)?.claudeAiOauth;
  const accessToken = oauth?.accessToken ?? oauth?.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) return null;
  return {
    provider: "claude",
    source,
    claudeOauth: {
      accessToken,
      refreshToken: oauth?.refreshToken ?? oauth?.refresh_token,
      expiresAt: oauth?.expiresAt ?? (typeof oauth?.expires_at === "number" ? oauth.expires_at : undefined),
      subscriptionType: oauth?.subscriptionType ?? oauth?.subscription_type,
      rateLimitTier: oauth?.rateLimitTier ?? oauth?.rate_limit_tier,
      scopes: oauth?.scopes ?? oauth?.scope,
      refreshTokenExpiresAt: oauth?.refreshTokenExpiresAt,
    },
  };
}

function meterWindow(label: string, m: any, _resp: HttpResponse): UsageWindow {
  return {
    label,
    usedPercent: clampPercent(m.utilization ?? m.percent),
    resetsAt: toIso(parseResetTime(m.resets_at)),
  };
}

function mergeOauth(beforeText: string | null, newOauth: { accessToken: string; refreshToken?: string; expiresAt?: number }): any {
  const current = beforeText ? safeParse(beforeText) : {};
  const oauth = { ...(current.claudeAiOauth ?? {}) };
  oauth.accessToken = newOauth.accessToken;
  if (newOauth.refreshToken) oauth.refreshToken = newOauth.refreshToken;
  if (newOauth.expiresAt !== undefined) oauth.expiresAt = newOauth.expiresAt;
  // refreshTokenExpiresAt and any other unknown fields are preserved by the spread.
  return { ...current, claudeAiOauth: oauth };
}

function safeParse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
