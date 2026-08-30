// Minimal read-only JSON HTTP API. Bind loopback by default (config.host).
// Endpoints: GET /health, GET /v1/quotas, GET /v1/quotas/:provider

import type { SnapshotStore } from "./store.js";
import type { Provider } from "./types.js";

export interface ServerDeps {
  store: SnapshotStore;
  providers: Provider[];
  startTime: number;
  version: string;
  host: string;
  port: number;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function createServer(deps: ServerDeps) {
  const { store, providers, startTime, version, host, port } = deps;
  const providerIds = new Set(providers.map((p) => p.id));

  return Bun.serve({
    hostname: host,
    port,
    fetch(req) {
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

      return json({ error: "not found" }, 404);
    },
  });
}
