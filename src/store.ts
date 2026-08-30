// SQLite-backed snapshot store using bun:sqlite (no ORM, no migrator).
// Keeps the latest snapshot per provider plus a bounded history.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { chmodSync } from "node:fs";
import type { ProviderSnapshot } from "./types.js";

export class SnapshotStore {
  private db: Database;

  constructor(dbPath: string, historyLimit: number) {
    const abs = resolve(dbPath);
    mkdirSync(dirname(abs), { recursive: true, mode: 0o700 });
    this.db = new Database(abs);
    this.db.run("PRAGMA journal_mode = WAL;");
    this.db.run(
      `CREATE TABLE IF NOT EXISTS snapshots (
        provider TEXT PRIMARY KEY,
        fetched_at TEXT NOT NULL,
        stale INTEGER NOT NULL,
        payload TEXT NOT NULL
      );`,
    );
    this.db.run(
      `CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        payload TEXT NOT NULL
      );`,
    );
    this.db.run("CREATE INDEX IF NOT EXISTS idx_history_provider ON history(provider);");
    try {
      chmodSync(abs, 0o600);
    } catch {
      /* best effort */
    }
    this.historyLimit = historyLimit;
    this.upsertSnapshot = this.db.prepare(
      `INSERT INTO snapshots(provider, fetched_at, stale, payload)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET
         fetched_at = excluded.fetched_at,
         stale = excluded.stale,
         payload = excluded.payload;`,
    );
    this.insertHistory = this.db.prepare(
      "INSERT INTO history(provider, fetched_at, payload) VALUES(?, ?, ?);",
    );
    this.selectSnapshot = this.db.query("SELECT payload FROM snapshots WHERE provider = ?;");
    this.selectAll = this.db.query("SELECT provider, payload FROM snapshots;");
  }

  private historyLimit: number;
  private upsertSnapshot: ReturnType<Database["prepare"]>;
  private insertHistory: ReturnType<Database["prepare"]>;
  private selectSnapshot: ReturnType<Database["query"]>;
  private selectAll: ReturnType<Database["query"]>;

  putSnapshot(snapshot: ProviderSnapshot): void {
    const payload = JSON.stringify(snapshot);
    this.upsertSnapshot.run(snapshot.provider, snapshot.fetchedAt, snapshot.stale ? 1 : 0, payload);
    this.insertHistory.run(snapshot.provider, snapshot.fetchedAt, payload);
    this.trimHistory(snapshot.provider);
  }

  private trimHistory(provider: string): void {
    const row = this.db.query("SELECT COUNT(*) AS c FROM history WHERE provider = ?;").get(provider) as
      | { c: number }
      | undefined;
    const count = row?.c ?? 0;
    if (count > this.historyLimit) {
      this.db
        .prepare("DELETE FROM history WHERE provider = ? AND id IN (SELECT id FROM history WHERE provider = ? ORDER BY id ASC LIMIT ?);")
        .run(provider, provider, count - this.historyLimit);
    }
  }

  getSnapshot(provider: string): ProviderSnapshot | null {
    const row = this.selectSnapshot.get(provider) as { payload: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.payload) as ProviderSnapshot;
    } catch {
      return null;
    }
  }

  getAllSnapshots(): Record<string, ProviderSnapshot> {
    const rows = this.selectAll.all() as { provider: string; payload: string }[];
    const out: Record<string, ProviderSnapshot> = {};
    for (const r of rows) {
      try {
        out[r.provider] = JSON.parse(r.payload) as ProviderSnapshot;
      } catch {
        /* skip corrupt row */
      }
    }
    return out;
  }

  close(): void {
    this.db.close();
  }
}
