import { expect, test, describe } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { SnapshotStore } from "../src/store.js";
import type { ProviderSnapshot } from "../src/types.js";

function tmpDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-store-"));
  return `${dir}/db.sqlite`;
}

function snap(provider: string, fetchedAt: string, stale = false): ProviderSnapshot {
  return { provider, plan: null, windows: [{ label: "Session", usedPercent: 1 }], fetchedAt, stale, error: null };
}

describe("SnapshotStore", () => {
  test("put then get returns same snapshot", () => {
    const store = new SnapshotStore(tmpDb(), 100);
    const s = snap("codex", "2026-01-01T00:00:00Z");
    store.putSnapshot(s);
    const got = store.getSnapshot("codex");
    expect(got?.provider).toBe("codex");
    expect(got?.windows[0].usedPercent).toBe(1);
    expect(got?.stale).toBe(false);
    store.close();
  });

  test("getSnapshot returns null when absent", () => {
    const store = new SnapshotStore(tmpDb(), 100);
    expect(store.getSnapshot("nope")).toBeNull();
    store.close();
  });

  test("getAllSnapshots returns latest per provider", () => {
    const store = new SnapshotStore(tmpDb(), 100);
    store.putSnapshot(snap("codex", "2026-01-01T00:00:00Z"));
    store.putSnapshot(snap("claude", "2026-01-02T00:00:00Z"));
    const all = store.getAllSnapshots();
    expect(Object.keys(all).sort()).toEqual(["claude", "codex"]);
    store.close();
  });

  test("history is trimmed to the configured limit", () => {
    const path = tmpDb();
    const store = new SnapshotStore(path, 2);
    for (let i = 0; i < 5; i++) {
      store.putSnapshot(snap("codex", `2026-01-0${i + 1}T00:00:00Z`));
    }
    store.close();
    // Reopen read-only to count history rows.
    const db = new Database(path, { readonly: true });
    const row = db.query("SELECT COUNT(*) AS c FROM history WHERE provider = 'codex';").get() as { c: number };
    db.close();
    expect(row.c).toBe(2);
  });
});
