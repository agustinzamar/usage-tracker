import { expect, test } from "bun:test";
import { summarizeSnapshot } from "../src/summary.js";
import type { ProviderSnapshot } from "../src/types.js";

function snap(windows: ProviderSnapshot["windows"]): ProviderSnapshot {
  return {
    provider: "opencode",
    plan: "Go",
    windows,
    fetchedAt: "2026-01-01T00:00:00Z",
    stale: false,
    error: null,
  };
}

test("summarizeSnapshot keys session/weekly/monthly in stable order, other windows apart", () => {
  const s = summarizeSnapshot(
    snap([
      { label: "Monthly", usedPercent: 10, resetsAt: "2026-03-01T00:00:00Z" },
      { label: "Session", usedPercent: 50, resetsAt: "2026-01-02T00:00:00Z" },
      { label: "Weekly", usedPercent: 30, resetsAt: "2026-01-07T00:00:00Z" },
    ]),
  );
  expect(s.windows.map((w) => w.key)).toEqual(["session", "weekly", "monthly"]);
  expect(s.windows[0].usedPercent).toBe(50);
  expect(s.other).toEqual([]);
  expect(s.entry.plan).toBe("Go");
});

test("summarizeSnapshot maps Sonnet to its own key and keeps non-key windows in other", () => {
  const s = summarizeSnapshot(
    snap([
      { label: "Session", usedPercent: 40 },
      { label: "Sonnet", usedPercent: 5 },
      { label: "Extra Usage", used: 1.2, unit: "dollars" },
    ]),
  );
  expect(s.windows.map((w) => w.key)).toEqual(["session", "sonnet"]);
  expect(s.other.map((w) => w.label)).toEqual(["Extra Usage"]);
});
