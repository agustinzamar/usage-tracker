import { expect, test } from "bun:test";
import { printSummary, relativeWhen } from "../src/cli.js";
import type { Config } from "../src/config.js";

const config: Config = {
  host: "127.0.0.1",
  port: 8787,
  pollIntervalMs: 300_000,
  requestTimeoutMs: 10_000,
  dbPath: "/tmp/usage-tracker-test.db",
  historyLimit: 100,
};

test("JSON output is only the parseable /v1/summary payload", async () => {
  const payload = {
    fetchedAt: "2026-01-01T00:00:00Z",
    providers: {
      codex: {
        entry: { plan: "Pro 5x", stale: false, error: null },
        windows: [{ key: "session", usedPercent: 42, resetsAt: "2026-01-02T00:00:00Z" }],
        other: [],
      },
    },
  };
  const output: string[] = [];
  const originalLog = console.log;
  console.log = (...args) => output.push(args.map(String).join(" "));
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    expect(input).toBe("http://127.0.0.1:8787/v1/summary");
    expect(new Headers(init?.headers).get("accept")).toBe("application/json");
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as unknown as typeof fetch;

  try {
    await printSummary(config, true, fetchImpl);
  } finally {
    console.log = originalLog;
  }

  expect(output).toEqual([JSON.stringify(payload)]);
  expect(JSON.parse(output[0])).toEqual(payload);
});

test("relative reset times use days after 24 hours", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  expect(relativeWhen("2026-01-01T23:30:00Z", now)).toBe("in 23h 30m");
  expect(relativeWhen("2026-01-02T00:00:00Z", now)).toBe("in 1d");
  expect(relativeWhen("2026-01-02T01:30:00Z", now)).toBe("in 1d 1h 30m");
});
