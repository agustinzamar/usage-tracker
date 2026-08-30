// Minimal read-only JSON HTTP API. Bind loopback by default (config.host).
// Endpoints: GET /health, GET /v1/quotas, GET /v1/quotas/:provider, GET /v1/summary

import type { SnapshotStore } from "./store.js";
import type { Provider } from "./types.js";
import { summarizeSnapshot } from "./summary.js";

export interface ServerDeps {
  store: SnapshotStore;
  providers: Provider[];
  startTime: number;
  version: string;
  host: string;
  port: number;
  apiToken?: string; // when set, all endpoints require Authorization: Bearer <token>
}

// Constant-time string comparison to avoid leaking token length/timing.
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function createServer(deps: ServerDeps) {
  const { store, providers, startTime, version, host, port, apiToken } = deps;
  const providerIds = new Set(providers.map((p) => p.id));

  return Bun.serve({
    hostname: host,
    port,
    fetch(req) {
      // Optional bearer auth. Version text is constant-time; the 401 body
      // never echoes the token.
      if (apiToken) {
        const header = req.headers.get("authorization") ?? "";
        const match = /^Bearer (.+)$/.exec(header);
        if (!match || !timingSafeEqual(match[1], apiToken)) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "content-type": "application/json; charset=utf-8" },
          });
        }
      }

      const url = new URL(req.url);
      const path = url.pathname;

      if (path === "/health" && req.method === "GET") {
        const snapshots = store.getAllSnapshots();
        const healthProviders = providers.map((p) => {
          const snap = snapshots[p.id];
          return {
            id: p.id,
            displayName: p.displayName,
            ok: !!snap && !snap.stale && !snap.error,
            stale: snap?.stale ?? false,
            fetchedAt: snap?.fetchedAt ?? null,
            error: snap?.error ?? null,
          };
        });
        return json({
          status: "ok",
          version,
          uptimeSeconds: Math.floor((Date.now() - startTime) / 1000),
          providers: healthProviders,
        });
      }

      if (path === "/v1/quotas" && req.method === "GET") {
        const snapshots = store.getAllSnapshots();
        // Preserve provider registration order.
        const byId: Record<string, unknown> = {};
        for (const p of providers) byId[p.id] = snapshots[p.id] ?? null;
        const latest = providers
          .map((p) => snapshots[p.id]?.fetchedAt)
          .filter((v): v is string => !!v)
          .sort()
          .pop();
        return json({ fetchedAt: latest ?? null, providers: byId });
      }

      const match = path.match(/^\/v1\/quotas\/([a-zA-Z0-9_-]+)$/);
      if (match && req.method === "GET") {
        const id = match[1];
        if (!providerIds.has(id)) {
          return json({ error: `unknown provider: ${id}` }, 404);
        }
        const snap = store.getSnapshot(id);
        if (!snap) {
          return json({ error: `no snapshot for provider: ${id}` }, 404);
        }
        return json(snap);
      }

      if (path === "/v1/summary" && req.method === "GET") {
        const snapshots = store.getAllSnapshots();
        const byId: Record<string, unknown> = {};
        for (const p of providers) {
          const snap = snapshots[p.id];
          byId[p.id] = snap ? summarizeSnapshot(snap) : null;
        }
        const latest = providers
          .map((p) => snapshots[p.id]?.fetchedAt)
          .filter((v): v is string => !!v)
          .sort()
          .pop();
        return json({ fetchedAt: latest ?? null, providers: byId });
      }

      return json({ error: "not found" }, 404);
    },
  });
}
