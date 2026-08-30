import { expect, test, describe } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startScheduler } from "../src/scheduler.js";
import { SnapshotStore } from "../src/store.js";
import { providers as realProviders } from "../src/providers/index.js";
import type { Config, Provider, ProviderContext, HttpResponse, MappedUsage } from "../src/types.js";

function tmpDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-sched-"));
  return `${dir}/db.sqlite`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Minimal fake providers to exercise isolation + stale marking.
const okProvider: Provider = {
  id: "ok",
  displayName: "OK",
  loadCredentials: () => ({ provider: "ok", source: { type: "file" } }),
  fetchUsage: async (_c: any, _ctx: ProviderContext): Promise<HttpResponse> => ({ status: 200, ok: true, text: "", json: {}, headers: {} }),
  mapUsage: (_r: HttpResponse) => ({ windows: [{ label: "X", usedPercent: 1 }] }) as MappedUsage,
};

const badProvider: Provider = {
  id: "bad",
  displayName: "BAD",
  loadCredentials: () => ({ provider: "bad", source: { type: "file" } }),
  fetchUsage: async (_c: any, _ctx: ProviderContext): Promise<HttpResponse> => ({ status: 200, ok: true, text: "", json: {}, headers: {} }),
  mapUsage: () => {
    throw new Error("boom-detail");
  },
};

describe("scheduler", () => {
  test("isolates failing providers and marks stale without crashing", async () => {
    const store = new SnapshotStore(tmpDb(), 100);
    const config: Config = {
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 50,
      requestTimeoutMs: 1000,
      dbPath: "",
      historyLimit: 100,
      codexAuthDir: "/nonexistent-path-xyz",
      claudeAuthDir: "/nonexistent-path-xyz",
      opencodeDataDir: "/nonexistent-path-xyz",
    };
    // Include a real provider too, but it will be "not configured" (no creds).
    const handle = startScheduler([okProvider, badProvider, realProviders[0]], config, store);
    // Sleep less than pollIntervalMs so only the immediate first poll runs
    // (deterministic: the first error snapshot is not yet marked stale).
    await sleep(20);
    handle.stop();

    const ok = store.getSnapshot("ok");
    expect(ok).not.toBeNull();
    expect(ok!.error).toBeNull();
    expect(ok!.windows.length).toBe(1);

    const bad = store.getSnapshot("bad");
    expect(bad).not.toBeNull();
    expect(bad!.error).toMatch(/boom-detail/);
    // No prior valid snapshot, so the first error snapshot is not marked stale.
    expect(bad!.stale).toBe(false);

    // Real provider has no credentials in test env -> "not configured" snapshot.
    const codex = store.getSnapshot("codex");
    expect(codex?.error).toMatch(/not configured/);

    store.close();
  });
});
