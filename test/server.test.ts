import { expect, test, describe } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server.js";
import { SnapshotStore } from "../src/store.js";
import { providers } from "../src/providers/index.js";
import type { ProviderSnapshot } from "../src/types.js";

function tmpDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-srv-"));
  return `${dir}/db.sqlite`;
}

describe("HTTP API", () => {
  test("GET /health, /v1/quotas, /v1/quotas/:provider, 404s", async () => {
    const store = new SnapshotStore(tmpDb(), 100);
    const snap: ProviderSnapshot = {
      provider: "codex",
      plan: "Pro 5x",
      windows: [{ label: "Session", usedPercent: 50, resetsAt: "2026-01-01T00:00:00Z" }],
      fetchedAt: "2026-01-01T00:00:00Z",
      stale: false,
      error: null,
    };
    store.putSnapshot(snap);

    const server = createServer({ store, providers, startTime: Date.now() - 5000, version: "9.9.9", host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${server.port}`;

    const health = (await (await fetch(`${base}/health`)).json()) as any;
    expect(health.status).toBe("ok");
    expect(health.version).toBe("9.9.9");
    expect(health.uptimeSeconds).toBeGreaterThanOrEqual(5);
    const codexHealth = health.providers.find((p: any) => p.id === "codex");
    expect(codexHealth.ok).toBe(true);

    const quotas = (await (await fetch(`${base}/v1/quotas`)).json()) as any;
    expect(quotas.providers.codex.plan).toBe("Pro 5x");
    expect(quotas.providers.codex.windows[0].usedPercent).toBe(50);

    const single = (await (await fetch(`${base}/v1/quotas/codex`)).json()) as any;
    expect(single.provider).toBe("codex");

    const missing = await fetch(`${base}/v1/quotas/doesnotexist`);
    expect(missing.status).toBe(404);

    const unknownRoute = await fetch(`${base}/nope`);
    expect(unknownRoute.status).toBe(404);

    server.stop();
    store.close();
  });

  test("GET /v1/summary projects key windows", async () => {
    const store = new SnapshotStore(tmpDb(), 100);
    store.putSnapshot({
      provider: "opencode",
      plan: "Go",
      windows: [
        { label: "Monthly", usedPercent: 10, resetsAt: "2026-03-01T00:00:00Z" },
        { label: "Session", usedPercent: 50, resetsAt: "2026-01-02T00:00:00Z" },
        { label: "Weekly", usedPercent: 30, resetsAt: "2026-01-07T00:00:00Z" },
      ],
      fetchedAt: "2026-01-01T00:00:00Z",
      stale: false,
      error: null,
    });

    const server = createServer({ store, providers, startTime: Date.now(), version: "9.9.9", host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${server.port}`;

    const sum = (await (await fetch(`${base}/v1/summary`)).json()) as any;
    expect(sum.providers.opencode.entry.plan).toBe("Go");
    expect(sum.providers.opencode.windows.map((w: any) => w.key)).toEqual(["session", "weekly", "monthly"]);
    expect(sum.providers.opencode.windows[0].usedPercent).toBe(50);
    expect(sum.providers.opencode.windows[2].resetsAt).toBe("2026-03-01T00:00:00Z");

    server.stop();
    store.close();
  });

  test("bearer auth: 401 without token, allowed with correct token", async () => {
    const store = new SnapshotStore(tmpDb(), 100);
    const server = createServer({
      store,
      providers,
      startTime: Date.now(),
      version: "1.0.0",
      host: "127.0.0.1",
      port: 0,
      apiToken: "secret-token",
    });
    const base = `http://127.0.0.1:${server.port}`;

    const noAuth = await fetch(`${base}/health`);
    expect(noAuth.status).toBe(401);

    const badToken = await fetch(`${base}/health`, {
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(badToken.status).toBe(401);

    // 401 body must not echo the token.
    const body = await noAuth.json();
    expect(JSON.stringify(body)).not.toContain("secret-token");

    const goodAuth = await fetch(`${base}/health`, {
      headers: { authorization: "Bearer secret-token" },
    });
    expect(goodAuth.status).toBe(200);

    server.stop();
    store.close();
  });
});
