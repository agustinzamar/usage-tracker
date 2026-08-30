// Polling loop. Immediate first poll, then every pollIntervalMs.
// Providers are isolated: one failing never breaks the others. On repeated
// failure we apply a basic exponential backoff (cap x8).

import type { Config, Provider, ProviderSnapshot, FetchImpl } from "./types.js";
import type { SnapshotStore } from "./store.js";
import { fetchAndMap } from "./providers/index.js";
import { log } from "./log.js";

export interface SchedulerHandle {
  stop(): void;
}

export function startScheduler(
  providers: Provider[],
  config: Config,
  store: SnapshotStore,
  fetchImpl?: FetchImpl,
  now: () => Date = () => new Date(),
): SchedulerHandle {
  const backoff = new Map<string, { failures: number; nextAttemptAt: number }>();

  async function pollOne(provider: Provider): Promise<void> {
    const st = backoff.get(provider.id) ?? { failures: 0, nextAttemptAt: 0 };
    if (Date.now() < st.nextAttemptAt) return; // still backing off

    const ctx = { config, fetchImpl, now };
    try {
      const cred = provider.loadCredentials(config);
      if (!cred) {
        store.putSnapshot({
          provider: provider.id,
          plan: null,
          windows: [],
          fetchedAt: now().toISOString(),
          stale: false,
          error: `${provider.id}: not configured (no credentials found)`,
        });
        st.failures = 0;
        return;
      }
      const mapped = await fetchAndMap(provider, cred, ctx);
      const snap: ProviderSnapshot = {
        provider: provider.id,
        plan: mapped.plan ?? null,
        windows: mapped.windows,
        fetchedAt: now().toISOString(),
        stale: false,
        error: null,
        extra: mapped.extra ?? null,
      };
      store.putSnapshot(snap);
      st.failures = 0;
      log.debug(`${provider.id}: ok (${snap.windows.length} windows)`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const last = store.getSnapshot(provider.id);
      const snap: ProviderSnapshot = last
        ? { ...last, stale: true, fetchedAt: now().toISOString(), error: message }
        : {
            provider: provider.id,
            plan: null,
            windows: [],
            fetchedAt: now().toISOString(),
            stale: false,
            error: message,
          };
      store.putSnapshot(snap);
      st.failures += 1;
      const factor = Math.min(2 ** st.failures, 8);
      st.nextAttemptAt = Date.now() + config.pollIntervalMs * factor;
      log.warn(`${provider.id}: poll failed: ${message}`);
    } finally {
      backoff.set(provider.id, st);
    }
  }

  async function pollAll(): Promise<void> {
    await Promise.all(providers.map(pollOne));
  }

  // Immediate first poll, then interval.
  void pollAll();
  const timer = setInterval(() => void pollAll(), config.pollIntervalMs);

  return {
    stop() {
      clearInterval(timer);
    },
  };
}
