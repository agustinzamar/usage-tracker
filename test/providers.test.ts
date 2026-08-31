import { expect, test, describe } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexProvider } from "../src/providers/codex.js";
import { claudeProvider, loadClaudeKeychainCredentials } from "../src/providers/claude.js";
import { opencodeProvider } from "../src/providers/opencode.js";
import { readJsonIfPresent } from "../src/credentials.js";
import type { CredentialState, HttpResponse } from "../src/types.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function b64url(obj: unknown): string {
  const json = JSON.stringify(obj);
  return Buffer.from(json).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("codex provider", () => {
  test("loadCredentials reads auth.json tokens", () => {
    const tmp = `${bunTmp()}/auth.json`;
    writeFileSync(tmp, JSON.stringify({ tokens: { access_token: "a", refresh_token: "r", account_id: "acc" }, OPENAI_API_KEY: "sk" }));
    const cfg = { codexAuthDir: bunTmp(), claudeAuthDir: "", opencodeDataDir: "" } as any;
    const cred = codexProvider.loadCredentials(cfg);
    expect(cred?.codexTokens?.accessToken).toBe("a");
    expect(cred?.codexTokens?.accountId).toBe("acc");
    expect(cred?.codexApiKey).toBe("sk");
  });

  test("loadCredentials returns null when missing", () => {
    const cfg = { codexAuthDir: "/nonexistent-path-xyz", claudeAuthDir: "", opencodeDataDir: "" } as any;
    expect(codexProvider.loadCredentials(cfg)).toBeNull();
  });

  test("needsRefresh true when JWT exp within 5 min", () => {
    const exp = Math.floor(Date.now() / 1000) + 60; // 1 min
    const token = `${b64url({ alg: "none" })}.${b64url({ exp })}.sig`;
    const cred: CredentialState = { provider: "codex", source: { type: "file" }, codexTokens: { accessToken: token } };
    expect(codexProvider.needsRefresh?.(cred)).toBe(true);
  });

  test("needsRefresh false when JWT exp far away", () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = `${b64url({ alg: "none" })}.${b64url({ exp })}.sig`;
    const cred: CredentialState = { provider: "codex", source: { type: "file" }, codexTokens: { accessToken: token } };
    expect(codexProvider.needsRefresh?.(cred)).toBe(false);
  });

  test("fetchUsage sends Bearer + ChatGPT-Account-Id", async () => {
    let captured: any = null;
    const fetchImpl = (async (_url: string, init: any) => {
      captured = init;
      return jsonResponse({});
    }) as unknown as typeof fetch;
    const cred: CredentialState = {
      provider: "codex",
      source: { type: "file" },
      codexTokens: { accessToken: "TOK", accountId: "ACC" },
    };
    await codexProvider.fetchUsage(cred, { config: {} as any, now: () => new Date(), fetchImpl });
    expect(captured.headers.Authorization).toBe("Bearer TOK");
    expect(captured.headers["ChatGPT-Account-Id"]).toBe("ACC");
  });

  test("mapUsage builds windows from rate_limit, credits, resets", () => {
    const resp: HttpResponse = {
      status: 200,
      ok: true,
      text: "",
      json: {
        rate_limit: {
          primary_window: { used_percent: 42, reset_at: 1700000000, limit_window_seconds: 18000 },
          secondary_window: { used_percent: 10, reset_at: 1700500000, limit_window_seconds: 604800 },
        },
        credits: { balance: 100.5 },
        rate_limit_reset_credits: { available_count: 3, resets_at: 1700100000 },
      },
      headers: {},
    };
    const cred: CredentialState = { provider: "codex", source: { type: "file" }, codexTokens: {} };
    const mapped = codexProvider.mapUsage(resp, cred, new Date());
    const labels = mapped.windows.map((w) => w.label);
    expect(labels).toContain("Session");
    expect(labels).toContain("Weekly");
    expect(labels).toContain("Credits");
    expect(labels).toContain("Rate Limit Resets");
    const session = mapped.windows.find((w) => w.label === "Session")!;
    expect(session.usedPercent).toBe(42);
    expect(session.periodMs).toBe(18000000);
    const credits = mapped.windows.find((w) => w.label === "Credits")!;
    expect(credits.used).toBe(100);
    expect(mapped.extra?.credits).toEqual({ usd: 4, count: 100 });
  });
});


describe("claude provider", () => {
  test("loadCredentials reads .credentials.json", () => {
    withoutClaudeEnvToken(() => {
      const dir = bunTmp();
      writeFileSync(`${dir}/.credentials.json`, JSON.stringify({ claudeAiOauth: { access_token: "a", refresh_token: "r", expires_at: Date.now() + 100000, subscription_type: "pro", rate_limit_tier: "1x" } }));
      const cfg = { claudeAuthDir: dir, codexAuthDir: "", opencodeDataDir: "" } as any;
      const cred = claudeProvider.loadCredentials(cfg);
      expect(cred?.claudeOauth?.accessToken).toBe("a");
      expect(cred?.claudeOauth?.subscriptionType).toBe("pro");
    });
  });

  test("needsRefresh true within 5 min", () => {
    const cred: CredentialState = { provider: "claude", source: { type: "file" }, claudeOauth: { expiresAt: Date.now() + 10000 } };
    expect(claudeProvider.needsRefresh?.(cred)).toBe(true);
  });

  test("needsRefresh false beyond 5 min", () => {
    const cred: CredentialState = { provider: "claude", source: { type: "file" }, claudeOauth: { expiresAt: Date.now() + 10 * 60000 } };
    expect(claudeProvider.needsRefresh?.(cred)).toBe(false);
  });

  test("fetchUsage sends anthropic-beta header", async () => {
    let captured: any = null;
    const fetchImpl = (async (_url: string, init: any) => {
      captured = init;
      return jsonResponse({});
    }) as unknown as typeof fetch;
    const cred: CredentialState = { provider: "claude", source: { type: "file" }, claudeOauth: { accessToken: "TOK" } };
    await claudeProvider.fetchUsage(cred, { config: {} as any, now: () => new Date(), fetchImpl });
    expect(captured.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
    expect(captured.headers.Authorization).toBe("Bearer TOK");
  });

  test("mapUsage builds plan + windows", () => {
    const resp: HttpResponse = {
      status: 200,
      ok: true,
      text: "",
      json: {
        five_hour: { utilization: 33, resets_at: "2026-01-01T00:00:00Z" },
        seven_day: { utilization: 12, resets_at: 1700000000000 },
        seven_day_sonnet: { utilization: 7, resets_at: 1700000000000 },
        limits: [
          { kind: "weekly_scoped", scope: { model: { display_name: "Fable" } }, percent: 5, resets_at: 1700000000000 },
        ],
        extra_usage: { is_enabled: true, used_credits: 150, monthly_limit: 2000 },
      },
      headers: {},
    };
    const cred: CredentialState = { provider: "claude", source: { type: "file" }, claudeOauth: { subscriptionType: "pro", rateLimitTier: "1x" } };
    const mapped = claudeProvider.mapUsage(resp, cred, new Date());
    expect(mapped.plan).toBe("Pro 1x");
    const labels = mapped.windows.map((w) => w.label);
    expect(labels).toContain("Session");
    expect(labels).toContain("Weekly");
    expect(labels).toContain("Sonnet");
    expect(labels).toContain("Fable");
    expect(labels).toContain("Extra Usage");
    const extra = mapped.windows.find((w) => w.label === "Extra Usage")!;
    expect(extra.used).toBe(1.5);
    expect(extra.limit).toBe(20);
  });
});

describe("opencode provider", () => {
  test("loadCredentials reads opencode-go key", () => {
    const dir = bunTmp();
    writeFileSync(`${dir}/auth.json`, JSON.stringify({ "opencode-go": { type: "api", key: "KEY123" } }));
    const cfg = { opencodeDataDir: dir, codexAuthDir: "", claudeAuthDir: "" } as any;
    const cred = opencodeProvider.loadCredentials(cfg);
    expect(cred?.opencodeKey).toBe("KEY123");
  });

  test("loadCredentials returns null without key", () => {
    const dir = bunTmp();
    writeFileSync(`${dir}/auth.json`, JSON.stringify({ other: {} }));
    const cfg = { opencodeDataDir: dir, codexAuthDir: "", claudeAuthDir: "" } as any;
    expect(opencodeProvider.loadCredentials(cfg)).toBeNull();
  });

  test("fetchUsage sends Bearer key", async () => {
    let captured: any = null;
    const fetchImpl = (async (_url: string, init: any) => {
      captured = init;
      return jsonResponse({});
    }) as unknown as typeof fetch;
    const cred: CredentialState = { provider: "opencode", source: { type: "file" }, opencodeKey: "KEY" };
    await opencodeProvider.fetchUsage(cred, { config: {} as any, now: () => new Date(), fetchImpl });
    expect(captured.headers.Authorization).toBe("Bearer KEY");
  });

  test("mapUsage builds 3 period windows", () => {
    const resp: HttpResponse = {
      status: 200,
      ok: true,
      text: "",
      json: {
        usage: {
          rolling: { percent: 50, resetsAt: "2026-01-01T00:00:00Z" },
          weekly: { percent: 20, resetsAt: "2026-01-02T00:00:00Z" },
          monthly: { percent: 5, resetsAt: "2026-01-03T00:00:00Z" },
        },
      },
      headers: {},
    };
    const cred: CredentialState = { provider: "opencode", source: { type: "file" }, opencodeKey: "k" };
    const mapped = opencodeProvider.mapUsage(resp, cred, new Date());
    expect(mapped.plan).toBe("Go");
    expect(mapped.windows.map((w) => w.label)).toEqual(["Session", "Weekly", "Monthly"]);
    const session = mapped.windows[0];
    expect(session.usedPercent).toBe(50);
    expect(session.periodMs).toBe(5 * 60 * 60 * 1000);
  });

  test("mapUsage throws on AuthError", () => {
    const resp: HttpResponse = { status: 401, ok: false, text: "", json: { error: { type: "AuthError", message: "bad" } }, headers: {} };
    const cred: CredentialState = { provider: "opencode", source: { type: "file" }, opencodeKey: "k" };
    expect(() => opencodeProvider.mapUsage(resp, cred, new Date())).toThrow(/unauthorized/);
  });
});

// Unique temp dir per test file.
let _dir: string | null = null;
function bunTmp(): string {
  if (!_dir) {
    _dir = mkdtempSync(join(tmpdir(), "usage-tracker-test-"));
  }
  return _dir;
}

function tmpFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-tf-"));
  const path = `${dir}/${name}`;
  writeFileSync(path, content);
  return path;
}

// The sandbox may have CLAUDE_CODE_OAUTH_TOKEN set; isolate file-based tests from it.
function withoutClaudeEnvToken(fn: () => void): void {
  const prev = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = prev;
  }
}

describe("claude provider: real camelCase file format", () => {
  test("loadCredentials reads camelCase fields", () => {
    withoutClaudeEnvToken(() => {
      const dir = bunTmp();
      writeFileSync(
        `${dir}/.credentials.json`,
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "a",
            refreshToken: "r",
            expiresAt: Date.now() + 100000,
            subscriptionType: "pro",
            rateLimitTier: "1x",
            scopes: ["user:profile"],
            refreshTokenExpiresAt: Date.now() + 999999,
          },
        }),
      );
      const cfg = { claudeAuthDir: dir, codexAuthDir: "", opencodeDataDir: "" } as any;
      const cred = claudeProvider.loadCredentials(cfg);
      expect(cred?.claudeOauth?.accessToken).toBe("a");
      expect(cred?.claudeOauth?.refreshToken).toBe("r");
      expect(cred?.claudeOauth?.subscriptionType).toBe("pro");
      expect(cred?.claudeOauth?.rateLimitTier).toBe("1x");
      expect(cred?.claudeOauth?.refreshTokenExpiresAt).toBeDefined();
    });
  });

  test("refresh writes camelCase, preserves unknown fields + refreshTokenExpiresAt, never snake", async () => {
    const path = tmpFile(
      "claude-creds.json",
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "OLD",
          refreshToken: "OLDREF",
          expiresAt: Date.now() + 100000,
          subscriptionType: "pro",
          rateLimitTier: "1x",
          scopes: ["user:profile"],
          refreshTokenExpiresAt: Date.now() + 999999,
          customField: "keep-me",
        },
        unrelated: "x",
      }),
    );
    const cfg = { claudeAuthDir: "", codexAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
    const cred: CredentialState = {
      provider: "claude",
      source: { type: "file", path },
      claudeOauth: { accessToken: "OLD", refreshToken: "OLDREF", expiresAt: Date.now() + 100000 },
    };
    // OAuth token endpoint returns snake_case.
    const fetchImpl = (async () => jsonResponse({ access_token: "NEW", refresh_token: "NEWREF", expires_in: 3600 })) as unknown as typeof fetch;
    const ctx = { config: cfg, fetchImpl, now: () => new Date() };
    const updated = await claudeProvider.refresh!(cred, ctx);
    expect(updated.claudeOauth?.accessToken).toBe("NEW");

    const onDisk = readJsonIfPresent(path) as any;
    expect(onDisk.claudeAiOauth.accessToken).toBe("NEW");
    expect(onDisk.claudeAiOauth.refreshToken).toBe("NEWREF");
    expect(typeof onDisk.claudeAiOauth.expiresAt).toBe("number");
    expect(onDisk.claudeAiOauth.refreshTokenExpiresAt).toBeDefined();
    expect(onDisk.claudeAiOauth.customField).toBe("keep-me");
    expect(onDisk.unrelated).toBe("x");
    // No snake_case keys written to the live file.
    expect(onDisk.claudeAiOauth.access_token).toBeUndefined();
    expect(onDisk.claudeAiOauth.refresh_token).toBeUndefined();
    expect(onDisk.claudeAiOauth.expires_at).toBeUndefined();
  });

  test("refresh throws sanitized error when access_token missing", async () => {
    const path = tmpFile("claude-noat.json", JSON.stringify({ claudeAiOauth: { accessToken: "OLD", refreshToken: "OLDREF" } }));
    const cfg = { claudeAuthDir: "", codexAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
    const cred: CredentialState = { provider: "claude", source: { type: "file", path }, claudeOauth: { accessToken: "OLD", refreshToken: "OLDREF" } };
    const fetchImpl = (async () => jsonResponse({ error: "bad" }, 200)) as unknown as typeof fetch;
    const ctx = { config: cfg, fetchImpl, now: () => new Date() };
    let threw = "";
    try {
      await claudeProvider.refresh!(cred, ctx);
    } catch (e) {
      threw = (e as Error).message;
    }
    expect(threw).toMatch(/no access_token/);
  });

  test("refresh handles missing expires_in without NaN", async () => {
    const path = tmpFile("claude-noexp.json", JSON.stringify({ claudeAiOauth: { accessToken: "OLD", refreshToken: "OLDREF", expiresAt: 123 } }));
    const cfg = { claudeAuthDir: "", codexAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
    const cred: CredentialState = { provider: "claude", source: { type: "file", path }, claudeOauth: { accessToken: "OLD", refreshToken: "OLDREF", expiresAt: 123 } };
    const fetchImpl = (async () => jsonResponse({ access_token: "NEW", refresh_token: "NEWREF" })) as unknown as typeof fetch;
    const ctx = { config: cfg, fetchImpl, now: () => new Date() };
    const updated = await claudeProvider.refresh!(cred, ctx);
    // expiresAt stays a finite number (preserved from before), not NaN.
    expect(updated.claudeOauth?.expiresAt).toBe(123);
    const onDisk = readJsonIfPresent(path) as any;
    expect(onDisk.claudeAiOauth.expiresAt).toBe(123);
  });

  test("persisted file credential takes precedence over CLAUDE_CODE_OAUTH_TOKEN", () => {
    const dir = bunTmp();
    // A persisted OAuth credential must win over the environment fallback.
    writeFileSync(`${dir}/.credentials.json`, JSON.stringify({ claudeAiOauth: { accessToken: "FILETOK", refreshToken: "r" } }));
    const prev = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "ENVTOK";
    try {
      const cfg = { claudeAuthDir: dir, codexAuthDir: "", opencodeDataDir: "" } as any;
      const cred = claudeProvider.loadCredentials(cfg);
      expect(cred?.source.type).toBe("file");
      expect(cred?.source.path).toBe(`${dir}/.credentials.json`);
      expect(cred?.claudeOauth?.accessToken).toBe("FILETOK");
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
      else process.env.CLAUDE_CODE_OAUTH_TOKEN = prev;
    }
  });

  test("CLAUDE_CODE_OAUTH_TOKEN remains the fallback when the file is absent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-tracker-claude-env-"));
    const prev = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "ENVTOK";
    try {
      const cfg = { claudeAuthDir: dir, codexAuthDir: "", opencodeDataDir: "" } as any;
      const cred = claudeProvider.loadCredentials(cfg);
      expect(cred?.source.type).toBe("env");
      expect(cred?.claudeOauth?.accessToken).toBe("ENVTOK");
      expect(claudeProvider.needsRefresh?.(cred!)).toBe(false);
      let threw = "";
      try {
        await claudeProvider.refresh!(cred!, { config: cfg, now: () => new Date() });
      } catch (e) {
        threw = (e as Error).message;
      }
      expect(threw).toMatch(/env credential cannot be refreshed/);
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
      else process.env.CLAUDE_CODE_OAUTH_TOKEN = prev;
    }
  });

  test("needsRefresh false when no reliable expiry info", () => {
    const cred: CredentialState = { provider: "claude", source: { type: "file" }, claudeOauth: {} };
    expect(claudeProvider.needsRefresh?.(cred)).toBe(false);
  });
});

describe("claude provider: macOS Keychain", () => {
  const keychainJson = JSON.stringify({
    claudeAiOauth: {
      accessToken: "KEYCHAIN_ACCESS",
      refreshToken: "KEYCHAIN_REFRESH",
      subscriptionType: "pro",
    },
  });

  test("loads current-user item with exact security arguments", () => {
    const calls: string[][] = [];
    const cred = loadClaudeKeychainCredentials({
      platform: "darwin",
      account: "alice",
      run: (args) => {
        calls.push([...args]);
        return { status: 0, stdout: keychainJson, stderr: "" };
      },
    });
    expect(calls).toEqual([["find-generic-password", "-a", "alice", "-s", "Claude Code-credentials", "-w"]]);
    expect(cred?.source).toEqual({ type: "keychain", service: "Claude Code-credentials", account: "alice", keychainScope: "current-user" });
    expect(cred?.claudeOauth?.accessToken).toBe("KEYCHAIN_ACCESS");
    expect(cred?.claudeOauth?.subscriptionType).toBe("pro");
  });

  test("falls back to legacy service-only lookup after not-found", () => {
    const calls: string[][] = [];
    const cred = loadClaudeKeychainCredentials({
      platform: "darwin",
      account: "alice",
      run: (args) => {
        calls.push([...args]);
        return calls.length === 1 ? { status: 44, stdout: "", stderr: "" } : { status: 0, stdout: keychainJson, stderr: "" };
      },
    });
    expect(calls).toEqual([
      ["find-generic-password", "-a", "alice", "-s", "Claude Code-credentials", "-w"],
      ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
    ]);
    expect(cred?.source).toEqual({ type: "keychain", service: "Claude Code-credentials", keychainScope: "legacy" });
  });

  test("returns null for missing keychain item and rejects malformed/error results", () => {
    const missing = loadClaudeKeychainCredentials({ platform: "darwin", account: "alice", run: () => ({ status: 44, stdout: "", stderr: "" }) });
    expect(missing).toBeNull();

    expect(() =>
      loadClaudeKeychainCredentials({ platform: "darwin", account: "alice", run: () => ({ status: 0, stdout: "not-json", stderr: "" }) }),
    ).toThrow(/not valid JSON/);
    expect(() =>
      loadClaudeKeychainCredentials({ platform: "darwin", account: "alice", run: () => ({ status: 36, stdout: "", stderr: "denied" }) }),
    ).toThrow(/status 36/);
  });

  test("rejects Keychain refresh before any network request", async () => {
    const cred: CredentialState = {
      provider: "claude",
      source: { type: "keychain", service: "Claude Code-credentials", keychainScope: "current-user" },
      claudeOauth: { accessToken: "KEYCHAIN_ACCESS", refreshToken: "KEYCHAIN_REFRESH" },
    };
    let fetchCalls = 0;
    const fetchImpl = (async () => {
      fetchCalls += 1;
      return jsonResponse({ access_token: "ROTATED", refresh_token: "ROTATED_REFRESH" });
    }) as unknown as typeof fetch;
    let threw = "";
    try {
      await claudeProvider.refresh!(cred, { config: { requestTimeoutMs: 5000 } as any, fetchImpl, now: () => new Date() });
    } catch (e) {
      threw = (e as Error).message;
    }
    expect(fetchCalls).toBe(0);
    expect(threw).toBe("claude: keychain credential refresh is unavailable; re-authenticate with Claude Code");
  });

  test("rejects numeric and object access tokens before falling back safely", () => {
    for (const accessToken of [123, { nested: "token" }]) {
      const calls: string[][] = [];
      const cred = loadClaudeKeychainCredentials({
        platform: "darwin",
        account: "alice",
        run: (args) => {
          calls.push([...args]);
          return calls.length === 1
            ? { status: 0, stdout: JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: "BAD" } }), stderr: "" }
            : { status: 0, stdout: keychainJson, stderr: "" };
        },
      });
      expect(calls).toHaveLength(2);
      expect(cred?.source.keychainScope).toBe("legacy");
      expect(cred?.claudeOauth?.accessToken).toBe("KEYCHAIN_ACCESS");
    }
  });

  test("does not invoke security outside macOS", () => {
    let called = false;
    const cred = loadClaudeKeychainCredentials({ platform: "linux", run: () => ((called = true), { status: 0, stdout: keychainJson, stderr: "" }) });
    expect(cred).toBeNull();
    expect(called).toBe(false);
  });
});

describe("codex provider: auth path resolution", () => {
  const baseCfg = { claudeAuthDir: "", opencodeDataDir: "" } as any;

  function withHome(home: string, fn: () => void): void {
    const prev = process.env.HOME;
    process.env.HOME = home;
    try {
      fn();
    } finally {
      process.env.HOME = prev;
    }
  }

  test("falls back to ~/.codex when ~/.config/codex missing", () => {
    const home = mkdtempSync(join(tmpdir(), "codex-home-"));
    mkdirSync(`${home}/.codex`, { recursive: true });
    writeFileSync(`${home}/.codex/auth.json`, JSON.stringify({ tokens: { access_token: "A", refresh_token: "R", account_id: "acc" } }));
    withHome(home, () => {
      const cred = codexProvider.loadCredentials({ ...baseCfg, codexAuthDir: undefined });
      expect(cred?.codexTokens?.accessToken).toBe("A");
      expect(cred?.source.path).toBe(`${home}/.codex/auth.json`);
    });
  });

  test("search prefers ~/.config/codex over ~/.codex", () => {
    const home = mkdtempSync(join(tmpdir(), "codex-home-"));
    mkdirSync(`${home}/.config/codex`, { recursive: true });
    mkdirSync(`${home}/.codex`, { recursive: true });
    writeFileSync(`${home}/.config/codex/auth.json`, JSON.stringify({ tokens: { access_token: "FIRST", refresh_token: "R" } }));
    writeFileSync(`${home}/.codex/auth.json`, JSON.stringify({ tokens: { access_token: "SECOND", refresh_token: "R" } }));
    withHome(home, () => {
      const cred = codexProvider.loadCredentials({ ...baseCfg, codexAuthDir: undefined });
      expect(cred?.codexTokens?.accessToken).toBe("FIRST");
      expect(cred?.source.path).toBe(`${home}/.config/codex/auth.json`);
    });
  });

  test("override dir wins and ignores ~/.codex", () => {
    const home = mkdtempSync(join(tmpdir(), "codex-home-"));
    mkdirSync(`${home}/.codex`, { recursive: true });
    writeFileSync(`${home}/.codex/auth.json`, JSON.stringify({ tokens: { access_token: "IGNORED", refresh_token: "R" } }));
    const override = mkdtempSync(join(tmpdir(), "codex-override-"));
    writeFileSync(`${override}/auth.json`, JSON.stringify({ tokens: { access_token: "USETHIS", refresh_token: "R2", account_id: "acc" } }));
    const cred = codexProvider.loadCredentials({ ...baseCfg, codexAuthDir: override });
    expect(cred?.codexTokens?.accessToken).toBe("USETHIS");
    expect(cred?.source.path).toBe(`${override}/auth.json`);
  });
});

describe("codex provider: defensive errors + needsRefresh", () => {
  test("needsRefresh false when no reliable expiry info", () => {
    const cred: CredentialState = { provider: "codex", source: { type: "file" }, codexTokens: { accessToken: "tok" } };
    expect(codexProvider.needsRefresh?.(cred)).toBe(false);
  });

  test("refresh reads nested error.code", async () => {
    const path = tmpFile("codex-nested.json", JSON.stringify({ tokens: { access_token: "OLD", refresh_token: "OLDREF" } }));
    const cfg = { codexAuthDir: "", claudeAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
    const cred: CredentialState = { provider: "codex", source: { type: "file", path }, codexTokens: { accessToken: "OLD", refreshToken: "OLDREF" } };
    const fetchImpl = (async () => jsonResponse({ error: { code: "refresh_token_expired" } }, 400)) as unknown as typeof fetch;
    let threw = "";
    try {
      await codexProvider.refresh!(cred, { config: cfg, fetchImpl, now: () => new Date() });
    } catch (e) {
      threw = (e as Error).message;
    }
    expect(threw).toMatch(/session expired/);
  });

  test("refresh reads error.error and top-level code", async () => {
    const cases = [
      { body: { error: { error: "refresh_token_reused" } }, msg: /refresh token reused/ },
      { body: { code: "refresh_token_invalidated" }, msg: /refresh token revoked/ },
    ];
    for (const c of cases) {
      const path = tmpFile("codex-nested2.json", JSON.stringify({ tokens: { access_token: "OLD", refresh_token: "OLDREF" } }));
      const cfg = { codexAuthDir: "", claudeAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
      const cred: CredentialState = { provider: "codex", source: { type: "file", path }, codexTokens: { accessToken: "OLD", refreshToken: "OLDREF" } };
      const fetchImpl = (async () => jsonResponse(c.body, 400)) as unknown as typeof fetch;
      let threw = "";
      try {
        await codexProvider.refresh!(cred, { config: cfg, fetchImpl, now: () => new Date() });
      } catch (e) {
        threw = (e as Error).message;
      }
      expect(threw).toMatch(c.msg);
    }
  });
});
