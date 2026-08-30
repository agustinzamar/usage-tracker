// `usagetracker usage` CLI client. Queries the local daemon's /v1/summary
// endpoint and prints a human-readable table. Pure client: no credential read,
// no fetch to providers, no DB access of its own.

import type { Config } from "./config.js";

interface SummaryResponse {
  fetchedAt: string | null;
  providers: Record<string, unknown>;
}

function baseUrl(config: Config): string {
  return `http://${config.host}:${config.port}`;
}

export function relativeWhen(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "n/a";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const diffMs = then - now;
  if (diffMs <= 0) return "resets now";
  const totalMin = Math.round(diffMs / 60000);
  if (totalMin < 60) return `in ${totalMin}min`;
  const totalHours = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (totalHours >= 24) {
    const d = Math.floor(totalHours / 24);
    const h = totalHours % 24;
    const parts = [`${d}d`];
    if (h > 0) parts.push(`${h}h`);
    if (m > 0) parts.push(`${m}m`);
    return `in ${parts.join(" ")}`;
  }
  return m > 0 ? `in ${totalHours}h ${m}m` : `in ${totalHours}h`;
}

function fmtWindow(w: any): string {
  const bits: string[] = [];
  if (typeof w.usedPercent === "number") {
    bits.push(`${w.label}: ${Math.round(w.usedPercent)}%`);
  } else if (typeof w.used === "number") {
    bits.push(`${w.label}: ${w.used}${w.limit ? `/${w.limit}` : ""}${w.unit ? ` ${w.unit}` : ""}`);
  }
  if (w.resetsAt) bits.push(`reset ${relativeWhen(w.resetsAt)}`);
  return bits.join(" · ");
}

export async function printSummary(config: Config, jsonOutput = false, fetchImpl: typeof fetch = fetch): Promise<void> {
  const url = `${baseUrl(config)}/v1/summary`;
  const headers: Record<string, string> = { accept: "application/json" };
  if (config.apiToken) headers.authorization = `Bearer ${config.apiToken}`;

  let resp: Response;
  try {
    resp = await fetchImpl(url, { headers });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`usage-tracker: cannot reach daemon at ${baseUrl(config)} (${detail})`);
    console.error("start it with `usage-tracker` (daemon) or `bun run start`, then retry");
    process.exit(1);
  }

  if (resp.status === 401) {
    console.error("usage-tracker: unauthorized — set UT_API_TOKEN to match the daemon");
    process.exit(1);
  }
  if (!resp.ok) {
    console.error(`usage-tracker: daemon returned ${resp.status}`);
    process.exit(1);
  }

  let body: SummaryResponse;
  try {
    body = (await resp.json()) as SummaryResponse;
  } catch (err) {
    console.error(`usage-tracker: bad daemon response (${err instanceof Error ? err.message : String(err)})`);
    process.exit(1);
    return; // unreachable, satisfies type narrowing
  }
  if (jsonOutput) {
    console.log(JSON.stringify(body));
    return;
  }

  render(body);
}

function render(data: SummaryResponse): void {
  const entries = Object.entries(data.providers ?? {});
  if (entries.length === 0) {
    console.log("no providers configured");
    process.exit(0);
  }

  const rows: string[] = [];
  for (const [provider, val] of entries) {
    if (val == null) {
      rows.push(`${provider}: no data yet`);
      continue;
    }
    const s = val as {
      entry?: { plan?: string | null; stale?: boolean; error?: string | null; fetchedAt?: string };
      windows?: any[];
    };
    const plan = s.entry?.plan ? ` (${s.entry.plan})` : "";
    const stale = s.entry?.stale ? " [stale]" : "";
    const error = s.entry?.error ? ` [error: ${s.entry.error}]` : "";
    rows.push(`${provider}${plan}${stale}${error}`);
    for (const w of s.windows ?? []) rows.push(`  ${fmtWindow(w)}`);
  }

  const asOf = data.fetchedAt ? ` (as of ${data.fetchedAt})` : "";
  console.log(`usage-tracker summary${asOf}`);
  console.log(rows.join("\n"));
}
