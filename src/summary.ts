// Human-facing projection of a provider snapshot onto the key quota windows.
// Pure helper: takes a stored snapshot, never touches credentials or network.

import type { ProviderSnapshot, UsageWindow } from "./types.js";

const KEY_BY_LABEL: Record<string, string> = {
  Session: "session",
  Weekly: "weekly",
  Monthly: "monthly",
  Sonnet: "sonnet",
};

export interface KeyWindow {
  key: string;
  label: string;
  usedPercent?: number;
  used?: number;
  limit?: number;
  unit?: string;
  resetsAt?: string | null;
  periodMs?: number;
}

export interface ProviderSummary {
  entry: {
    provider: string;
    plan?: string | null;
    fetchedAt: string;
    stale: boolean;
    error?: string | null;
  };
  windows: KeyWindow[]; // session, weekly, monthly, sonnet present when the provider exposed them
  other: UsageWindow[]; // non-key windows (e.g. Credits, Extra Usage, named limits)
}

export function summarizeSnapshot(snapshot: ProviderSnapshot): ProviderSummary {
  const keyed: KeyWindow[] = [];
  const other: UsageWindow[] = [];
  for (const w of snapshot.windows) {
    const key = KEY_BY_LABEL[w.label];
    if (key) {
      keyed.push({ key, label: w.label, ...pickWindow(w) });
    } else {
      other.push(w);
    }
  }
  // Key windows in a stable order, ignoring provider ordering differences.
  keyed.sort((a, b) => rank(a.key) - rank(b.key));
  return {
    entry: {
      provider: snapshot.provider,
      plan: snapshot.plan,
      fetchedAt: snapshot.fetchedAt,
      stale: snapshot.stale,
      error: snapshot.error,
    },
    windows: keyed,
    other,
  };
}

function pickWindow(w: UsageWindow) {
  return {
    usedPercent: w.usedPercent,
    used: w.used,
    limit: w.limit,
    unit: w.unit,
    resetsAt: w.resetsAt,
    periodMs: w.periodMs,
  };
}

function rank(key: string): number {
  switch (key) {
    case "session":
      return 0;
    case "weekly":
      return 1;
    case "monthly":
      return 2;
    case "sonnet":
      return 3;
    default:
      return 99;
  }
}
