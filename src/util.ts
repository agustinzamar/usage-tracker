// Shared HTTP + parsing helpers used by every provider.
// No secrets are logged; error text is sanitized at the provider boundary.

import type { FetchImpl, HttpResponse } from "./types.js";
import { log } from "./log.js";

// Fetch with an abort timeout. Returns a normalized HttpResponse so tests can
// inject a mock fetch that returns the same shape.
export async function httpRequest(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<HttpResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headersOut: Record<string, string> = {};
  if (init.headers) {
    const h = init.headers as Record<string, string>;
    for (const k of Object.keys(h)) headersOut[k.toLowerCase()] = h[k];
  }
  try {
    const resp = await fetchImpl(url, { ...init, signal: controller.signal });
    const text = await resp.text();
    let json: unknown = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null; // non-JSON body; callers handle by status + raw text
      }
    }
    const headers: Record<string, string> = {};
    resp.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    return { status: resp.status, ok: resp.ok, text, json, headers };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    log.debug(`http error ${url}: ${reason}`);
    // Surface a sanitized, status-less failure the caller maps to a snapshot error.
    return { status: 0, ok: false, text: reason, json: null, headers: {} };
  } finally {
    clearTimeout(timer);
  }
}

// Coerce an unknown JSON value into a number, tolerating strings and booleans.
export function toNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  return undefined;
}

export function clampPercent(p: unknown): number | undefined {
  const n = toNumber(p);
  if (n === undefined) return undefined;
  if (n < 0) return 0;
  if (n > 100) return 100;
  return n;
}

// Parse an ISO-8601 string OR an epoch value (seconds if < 1e10 else ms) into a
// Date, matching OpenUsage's resets_at handling. Returns null when unparseable.
export function parseResetTime(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms);
  }
  const n = toNumber(value);
  if (n === undefined) return null;
  // abs(number) < 1e10 => seconds, else already milliseconds
  const ms = Math.abs(n) < 1e10 ? n * 1000 : n;
  return new Date(ms);
}

export function toIso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

// Decode a JWT payload segment without verifying signature (read-only metadata).
export function jwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  let b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4 !== 0) b64 += "=";
  try {
    const json = atob(b64);
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}
