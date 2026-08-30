// Normalized data model shared across providers, store, and HTTP API.
// Provider-specific payloads are mapped INTO this shape; secrets never enter it.

export type FetchImpl = typeof fetch;

export interface HttpResponse {
  status: number;
  ok: boolean;
  text: string;
  json: unknown | null;
  headers: Record<string, string>;
}

export type WindowUnit = "percent" | "dollars" | "count" | "credits";

export interface UsageWindow {
  label: string;
  usedPercent?: number; // 0-100
  used?: number;
  limit?: number;
  unit?: WindowUnit;
  resetsAt?: string | null; // ISO-8601
  periodMs?: number;
}

export interface ProviderSnapshot {
  provider: string;
  plan?: string | null;
  windows: UsageWindow[];
  fetchedAt: string; // ISO-8601
  stale: boolean;
  error?: string | null;
  extra?: Record<string, unknown> | null; // sanitized provider-specific payload
}

export type CredentialSourceType = "file" | "env" | "keychain";

export interface CredentialSource {
  type: CredentialSourceType;
  path?: string; // present for type === "file"
  service?: string; // present for type === "keychain"
  account?: string; // present when the keychain lookup used an account
  keychainScope?: "current-user" | "legacy"; // present for type === "keychain"
}

// Unified credential state. Each provider populates only its own slice.
// The on-disk file format is provider-specific; we parse into this shape and
// keep the source path so token rotation can be written back safely.
export interface CredentialState {
  provider: string;
  source: CredentialSource;
  // Codex
  codexTokens?: {
    accessToken?: string;
    refreshToken?: string;
    idToken?: string;
    accountId?: string;
  };
  codexApiKey?: string;
  codexLastRefresh?: string; // ISO-8601 from auth.json last_refresh
  // Claude
  claudeOauth?: {
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number; // epoch ms
    subscriptionType?: string;
    rateLimitTier?: string;
    scopes?: string[];
    refreshTokenExpiresAt?: number; // epoch ms
  };
  // OpenCode Go
  opencodeKey?: string;
}

export interface MappedUsage {
  plan?: string | null;
  windows: UsageWindow[];
  extra?: Record<string, unknown> | null;
}

export interface ProviderContext {
  config: Config;
  fetchImpl?: FetchImpl;
  now: () => Date;
}

// A provider knows how to locate credentials, fetch usage, and map the response.
export interface Provider {
  id: string;
  displayName: string;
  loadCredentials(config: Config): CredentialState | null;
  needsRefresh?(cred: CredentialState): boolean;
  refresh?(cred: CredentialState, ctx: ProviderContext): Promise<CredentialState>;
  fetchUsage(cred: CredentialState, ctx: ProviderContext): Promise<HttpResponse>;
  mapUsage(resp: HttpResponse, cred: CredentialState, now: Date): MappedUsage;
}

// Re-exported so providers/tests can import Config from one place.
import type { Config } from "./config.js";
export type { Config };
