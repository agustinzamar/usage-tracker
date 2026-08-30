// Codex (ChatGPT Codex CLI) provider.
// Source: /tmp/opencode/openusage/Sources/OpenUsage/Providers/Codex

import type { Config, CredentialState, HttpResponse, Provider, ProviderContext, UsageWindow } from "../types.js";
import { httpRequest, toNumber, clampPercent, parseResetTime, toIso, jwtPayload } from "../util.js";
import { readJsonIfPresent, readTextIfPresent, safeUpdateCredentialJson } from "../credentials.js";

const AUTH_URL = "https://auth.openai.com/oauth/token";
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const SESSION_SECONDS = 18000;
const WEEKLY_SECONDS = 604800;
const CREDIT_USD_RATE = 0.04;

interface CodexAuth {
  tokens?: {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    account_id?: string;
  };
  last_refresh?: string;
  OPENAI_API_KEY?: string;
  [k: string]: unknown;
}

export const codexProvider: Provider = {
  id: "codex",
  displayName: "Codex (ChatGPT)",

  loadCredentials(config: Config): CredentialState | null {
    const path = findCodexAuthPath(config);
    if (!path) return null;
    const auth = readJsonIfPresent(path) as CodexAuth | null;
    const tokens = auth?.tokens;
    if (!auth || !tokens?.access_token) return null;
    return {
      provider: "codex",
      source: { type: "file", path },
      codexTokens: {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        idToken: tokens.id_token,
        accountId: tokens.account_id,
      },
      codexApiKey: auth.OPENAI_API_KEY,
      codexLastRefresh: auth.last_refresh,
    };
  },

  needsRefresh(cred: CredentialState): boolean {
    const access = cred.codexTokens?.accessToken;
    if (!access) return false; // no token => no reliable expiry; 401 triggers refresh
    const payload = jwtPayload(access);
    const exp = toNumber(payload?.exp);
    if (exp !== undefined) {
      // exp is epoch seconds
      const msUntil = exp * 1000 - Date.now();
      return msUntil <= 5 * 60 * 1000;
    }
    // Fallback: refresh only if last refresh older than 8 days.
    const last = cred.codexLastRefresh ? Date.parse(cred.codexLastRefresh) : NaN;
    if (!Number.isNaN(last)) return Date.now() - last > 8 * 24 * 60 * 60 * 1000;
    // No reliable expiry info: never force a proactive refresh.
    return false;
  },

  async refresh(cred: CredentialState, ctx: ProviderContext): Promise<CredentialState> {
    const path = cred.source.path;
    if (!path) throw new Error("codex: missing credential path");
    const refreshToken = cred.codexTokens?.refreshToken;
    if (!refreshToken) throw new Error("codex: no refresh token available");

    const beforeText = readTextIfPresent(path);
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: refreshToken,
    });
    const fetchImpl = ctx.fetchImpl ?? fetch;
    const resp = await httpRequest(
      fetchImpl,
      AUTH_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      },
      ctx.config.requestTimeoutMs,
    );
    if (!resp.ok) {
      const errCode = codexErrorCode(resp.json as any);
      if (errCode === "refresh_token_expired") throw new Error("codex: session expired (refresh token)");
      if (errCode === "refresh_token_reused") throw new Error("codex: refresh token reused (concurrent session)");
      if (errCode === "refresh_token_invalidated") throw new Error("codex: refresh token revoked");
      throw new Error(`codex: token refresh failed (status ${resp.status})`);
    }
    const data = resp.json as any;
    const updatedAuth = mergeTokens(beforeText, {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      id_token: data.id_token,
    });
    const result = safeUpdateCredentialJson(path, () => updatedAuth, beforeText);
    if (!result.written) {
      throw new Error("codex: credential file changed concurrently, aborting refresh");
    }
    return {
      ...cred,
      codexTokens: {
        ...cred.codexTokens,
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? cred.codexTokens?.refreshToken,
        idToken: data.id_token ?? cred.codexTokens?.idToken,
      },
      codexLastRefresh: ctx.now().toISOString(),
    };
  },

  async fetchUsage(cred: CredentialState, ctx: ProviderContext): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cred.codexTokens?.accessToken ?? ""}`,
      Accept: "application/json",
    };
    const accountId = cred.codexTokens?.accountId;
    if (accountId) headers["ChatGPT-Account-Id"] = accountId;
    const fetchImpl = ctx.fetchImpl ?? fetch;
    return httpRequest(fetchImpl, USAGE_URL, { method: "GET", headers }, ctx.config.requestTimeoutMs);
  },

  mapUsage(resp: HttpResponse, _cred: CredentialState, now: Date): { plan?: string | null; windows: UsageWindow[]; extra?: Record<string, unknown> | null } {
    const body = (resp.json ?? {}) as any;
    const windows: UsageWindow[] = [];
    const rl = body.rate_limit;
    if (rl) {
      pushWindow(windows, "primary", rl.primary_window, resp.headers["x-codex-primary-used-percent"], now);
      pushWindow(windows, "secondary", rl.secondary_window, resp.headers["x-codex-secondary-used-percent"], now);
      if (Array.isArray(rl.additional_rate_limits)) {
        for (const item of rl.additional_rate_limits) {
          const w = item?.rate_limit;
          if (!w) continue;
          const name = item.metered_feature || item.limit_name || "additional";
          windows.push(buildWindow(titleCase(name), w, undefined, now));
        }
      }
    }

    const creditsCount = toNumber(body.credits?.balance) ?? toNumber(resp.headers["x-codex-credits-balance"]);
    if (creditsCount !== undefined) {
      const count = Math.floor(creditsCount);
      windows.push({ label: "Credits", used: count, unit: "count" });
    }
    const resets = body.rate_limit_reset_credits;
    const available = toNumber(resets?.available_count);
    if (available !== undefined) {
      windows.push({
        label: "Rate Limit Resets",
        used: available,
        unit: "count",
        resetsAt: toIso(parseResetTime(resets?.resets_at)),
      });
    }

    const extra: Record<string, unknown> = {};
    if (creditsCount !== undefined) extra.credits = { usd: Math.floor(creditsCount) * CREDIT_USD_RATE, count: Math.floor(creditsCount) };

    const planType = body.plan_type;
    let plan: string | null = null;
    if (planType === "prolite") plan = "Pro 5x";
    else if (planType === "pro") plan = "Pro 20x";
    else if (typeof planType === "string") plan = planType;

    return { plan, windows, extra: Object.keys(extra).length ? extra : null };
  },
};

function pushWindow(windows: UsageWindow[], hint: "primary" | "secondary", w: any, headerPct: string | undefined, now: Date): void {
  if (!w) return;
  windows.push(buildWindow(hint === "primary" ? "Session" : "Weekly", w, headerPct, now));
}

function buildWindow(label: string, w: any, headerPct: string | undefined, now: Date): UsageWindow {
  let pct = clampPercent(w.used_percent);
  if (pct === undefined && headerPct !== undefined) pct = clampPercent(headerPct);
  const periodSeconds = toNumber(w.limit_window_seconds);
  let periodLabel = label;
  if (periodSeconds === SESSION_SECONDS) periodLabel = "Session";
  else if (periodSeconds === WEEKLY_SECONDS) periodLabel = "Weekly";
  const resetsAt =
    parseResetTime(w.reset_at) ??
    (toNumber(w.reset_after_seconds) !== undefined ? new Date(now.getTime() + toNumber(w.reset_after_seconds)! * 1000) : null);
  return {
    label: periodLabel,
    usedPercent: pct,
    resetsAt: toIso(resetsAt),
    periodMs: periodSeconds !== undefined ? periodSeconds * 1000 : undefined,
  };
}

function mergeTokens(beforeText: string | null, newTokens: { access_token: string; refresh_token?: string; id_token?: string }): any {
  const current = beforeText ? safeParse(beforeText) : {};
  const tokens = { ...(current.tokens ?? {}) };
  tokens.access_token = newTokens.access_token;
  if (newTokens.refresh_token) tokens.refresh_token = newTokens.refresh_token;
  if (newTokens.id_token) tokens.id_token = newTokens.id_token;
  return { ...current, tokens, last_refresh: new Date().toISOString() };
}

// Locate the codex auth.json.
// `config.codexAuthDir` is set ONLY when UT_CODEX_AUTH_DIR/CODEX_HOME is provided
// (a single override). Without it, search `~/.config/codex/auth.json` then
// `~/.codex/auth.json`, using the first file with a usable OAuth token.
function findCodexAuthPath(config: Config): string | null {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  const override = config.codexAuthDir;
  if (override) {
    return `${override}/auth.json`;
  }
  const candidates = [`${home}/.config/codex/auth.json`, `${home}/.codex/auth.json`];
  for (const p of candidates) {
    const auth = readJsonIfPresent(p) as CodexAuth | null;
    if (auth?.tokens?.access_token) return p;
  }
  return null;
}

// Defensively extract an error code from Codex's OAuth error envelopes:
// nested `error.code`, nested `error.error`, or top-level `code`.
function codexErrorCode(json: unknown): string | undefined {
  if (!json || typeof json !== "object") return undefined;
  const obj = json as Record<string, unknown>;
  const err = obj.error;
  if (typeof err === "string") return err; // legacy flat error string
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    return (e.code as string | undefined) ?? (e.error as string | undefined);
  }
  return obj.code as string | undefined;
}

function safeParse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}
