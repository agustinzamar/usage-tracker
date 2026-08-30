// OpenCode Go provider (opencode.ai Zen Go usage endpoint).
// Source: /tmp/opencode/openusage/Sources/OpenUsage/Providers/OpenCode

import type { Config, CredentialState, HttpResponse, Provider, ProviderContext, UsageWindow } from "../types.js";
import { httpRequest, clampPercent, parseResetTime, toIso } from "../util.js";
import { readJsonIfPresent } from "../credentials.js";

const USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
const SESSION_MS = 5 * 60 * 60 * 1000;
const WEEKLY_MS = 7 * 24 * 60 * 60 * 1000;
const MONTHLY_MS = 30 * 24 * 60 * 60 * 1000;

interface OpenCodeAuth {
  "opencode-go"?: { type?: string; key?: string };
  [k: string]: unknown;
}

export const opencodeProvider: Provider = {
  id: "opencode",
  displayName: "OpenCode Go",

  loadCredentials(config: Config): CredentialState | null {
    const path = `${config.opencodeDataDir}/auth.json`;
    const auth = readJsonIfPresent(path) as OpenCodeAuth | null;
    const key = auth?.["opencode-go"]?.key;
    if (!key) return null;
    return {
      provider: "opencode",
      source: { type: "file", path },
      opencodeKey: key,
    };
  },

  async fetchUsage(cred: CredentialState, ctx: ProviderContext): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cred.opencodeKey ?? ""}`,
      Accept: "application/json",
    };
    const fetchImpl = ctx.fetchImpl ?? fetch;
    return httpRequest(fetchImpl, USAGE_URL, { method: "GET", headers }, ctx.config.requestTimeoutMs);
  },

  mapUsage(resp: HttpResponse): { plan?: string | null; windows: UsageWindow[]; extra?: Record<string, unknown> | null } {
    const body = (resp.json ?? {}) as any;
    const err = body?.error;
    if (err) {
      const type = err.type;
      if (type === "AuthError") throw new Error("opencode: unauthorized (check opencode-go key)");
      if (type === "EntitlementError") throw new Error("opencode: no active subscription");
      throw new Error(`opencode: api error (${type ?? "unknown"})`);
    }
    const usage = body?.usage;
    if (!usage) throw new Error("opencode: missing usage payload");

    const windows: UsageWindow[] = [];
    if (usage.rolling) windows.push(periodWindow("Session", usage.rolling, SESSION_MS));
    if (usage.weekly) windows.push(periodWindow("Weekly", usage.weekly, WEEKLY_MS));
    if (usage.monthly) windows.push(periodWindow("Monthly", usage.monthly, MONTHLY_MS));

    return { plan: "Go", windows, extra: null };
  },
};

function periodWindow(label: string, m: any, periodMs: number): UsageWindow {
  return {
    label,
    usedPercent: clampPercent(m.percent),
    resetsAt: toIso(parseResetTime(m.resetsAt)),
    periodMs,
  };
}
