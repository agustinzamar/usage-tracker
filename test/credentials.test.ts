import { expect, test, describe } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeUpdateCredentialJson, readTextIfPresent, readJsonIfPresent } from "../src/credentials.js";
import { codexProvider } from "../src/providers/codex.js";
import { claudeProvider } from "../src/providers/claude.js";
import type { CredentialState } from "../src/types.js";

function tmpFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-cred-"));
  const path = `${dir}/${name}`;
  writeFileSync(path, content);
  return path;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("safeUpdateCredentialJson", () => {
  test("writes and preserves unknown fields", () => {
    const path = tmpFile("a.json", JSON.stringify({ a: 1, keep: "me" }));
    const before = readTextIfPresent(path);
    const res = safeUpdateCredentialJson(path, (cur) => ({ ...cur, a: 2 }), before);
    expect(res.written).toBe(true);
    const after = readJsonIfPresent(path) as any;
    expect(after.a).toBe(2);
    expect(after.keep).toBe("me");
  });

  test("refuses to write on concurrent change (compare-before-write)", () => {
    const path = tmpFile("b.json", JSON.stringify({ a: 1 }));
    const before = readTextIfPresent(path);
    // Simulate the CLI editing the file concurrently.
    Bun.write(path, JSON.stringify({ a: 999 }));
    const res = safeUpdateCredentialJson(path, (cur) => ({ ...cur, a: 2 }), before);
    expect(res.written).toBe(false);
    expect(res.reason).toBe("concurrent-change");
    const after = readJsonIfPresent(path) as any;
    expect(after.a).toBe(999); // unchanged by us
  });

  test("creates file when beforeText is null", () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-tracker-cred-"));
    const path = `${dir}/new.json`;
    const res = safeUpdateCredentialJson(path, () => ({ created: true }), null);
    expect(res.written).toBe(true);
    expect((readJsonIfPresent(path) as any).created).toBe(true);
  });
});

describe("codex token rotation", () => {
  test("refresh writes new tokens, preserves unknown fields, never logs secret", async () => {
    const path = tmpFile(
      "codex-auth.json",
      JSON.stringify({
        tokens: { access_token: "OLD", refresh_token: "OLDREF", account_id: "acc" },
        OPENAI_API_KEY: "sk-secret",
        customField: "keep-me",
      }),
    );
    const cfg = { codexAuthDir: "", claudeAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
    const cred: CredentialState = {
      provider: "codex",
      source: { type: "file", path },
      codexTokens: { accessToken: "OLD", refreshToken: "OLDREF", accountId: "acc" },
      codexApiKey: "sk-secret",
    };
    const fetchImpl = (async () => jsonResponse({ access_token: "NEW", refresh_token: "NEWREF", id_token: "NEWID" })) as unknown as typeof fetch;
    const ctx = { config: cfg, fetchImpl, now: () => new Date() };
    const updated = await codexProvider.refresh!(cred, ctx);
    expect(updated.codexTokens?.accessToken).toBe("NEW");

    const onDisk = readJsonIfPresent(path) as any;
    expect(onDisk.tokens.access_token).toBe("NEW");
    expect(onDisk.tokens.refresh_token).toBe("NEWREF");
    expect(onDisk.tokens.account_id).toBe("acc");
    expect(onDisk.OPENAI_API_KEY).toBe("sk-secret");
    expect(onDisk.customField).toBe("keep-me");
    expect(typeof onDisk.last_refresh).toBe("string");
  });

  test("refresh throws sanitized error on invalid_grant", async () => {
    const path = tmpFile("codex-auth2.json", JSON.stringify({ tokens: { access_token: "OLD", refresh_token: "OLDREF" } }));
    const cfg = { codexAuthDir: "", claudeAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
    const cred: CredentialState = { provider: "codex", source: { type: "file", path }, codexTokens: { accessToken: "OLD", refreshToken: "OLDREF" } };
    const fetchImpl = (async () => jsonResponse({ error: "refresh_token_expired" }, 400)) as unknown as typeof fetch;
    const ctx = { config: cfg, fetchImpl, now: () => new Date() };
    let threw = "";
    try {
      await codexProvider.refresh!(cred, ctx);
    } catch (e) {
      threw = (e as Error).message;
    }
    expect(threw).toMatch(/session expired/);
    expect(threw).not.toMatch(/OLDREF/);
  });

  test("CAS concurrent-change prevents continuing with the new token", async () => {
    const path = tmpFile(
      "codex-cas.json",
      JSON.stringify({ tokens: { access_token: "OLD", refresh_token: "OLDREF", account_id: "acc" }, customField: "keep" }),
    );
    const cfg = { codexAuthDir: "", claudeAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
    const cred: CredentialState = {
      provider: "codex",
      source: { type: "file", path },
      codexTokens: { accessToken: "OLD", refreshToken: "OLDREF", accountId: "acc" },
    };
    // Simulate the CLI rotating the token concurrently while we refresh.
    const fetchImpl = (async () => {
      writeFileSync(path, JSON.stringify({ tokens: { access_token: "CONCURRENT", refresh_token: "CONCURRENTREF" } }));
      return jsonResponse({ access_token: "NEW", refresh_token: "NEWREF", id_token: "NEWID" });
    }) as unknown as typeof fetch;
    const ctx = { config: cfg, fetchImpl, now: () => new Date() };
    let threw = "";
    try {
      await codexProvider.refresh!(cred, ctx);
    } catch (e) {
      threw = (e as Error).message;
    }
    expect(threw).toMatch(/concurrently/);
    // The rotated NEW token was NOT persisted; the concurrent CLI edit stands.
    const onDisk = readJsonIfPresent(path) as any;
    expect(onDisk.tokens.access_token).toBe("CONCURRENT");
    expect(onDisk.tokens.access_token).not.toBe("NEW");
  });
});

describe("claude token rotation (CAS)", () => {
  test("CAS concurrent-change prevents continuing with the new token", async () => {
    const path = tmpFile(
      "claude-cas.json",
      JSON.stringify({ claudeAiOauth: { accessToken: "OLD", refreshToken: "OLDREF", expiresAt: Date.now() + 100000, customField: "keep" } }),
    );
    const cfg = { claudeAuthDir: "", codexAuthDir: "", opencodeDataDir: "", requestTimeoutMs: 5000 } as any;
    const cred: CredentialState = {
      provider: "claude",
      source: { type: "file", path },
      claudeOauth: { accessToken: "OLD", refreshToken: "OLDREF", expiresAt: Date.now() + 100000 },
    };
    const fetchImpl = (async () => {
      writeFileSync(path, JSON.stringify({ claudeAiOauth: { accessToken: "CONCURRENT", refreshToken: "CONCURRENTREF", expiresAt: 1 } }));
      return jsonResponse({ access_token: "NEW", refresh_token: "NEWREF", expires_in: 3600 });
    }) as unknown as typeof fetch;
    const ctx = { config: cfg, fetchImpl, now: () => new Date() };
    let threw = "";
    try {
      await claudeProvider.refresh!(cred, ctx);
    } catch (e) {
      threw = (e as Error).message;
    }
    expect(threw).toMatch(/concurrently/);
    const onDisk = readJsonIfPresent(path) as any;
    expect(onDisk.claudeAiOauth.accessToken).toBe("CONCURRENT");
    expect(onDisk.claudeAiOauth.accessToken).not.toBe("NEW");
  });
});
