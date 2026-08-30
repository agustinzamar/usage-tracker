// Provider registry + shared fetch/refresh/map orchestration.

import type { CredentialState, MappedUsage, Provider, ProviderContext } from "../types.js";
import { codexProvider } from "./codex.js";
import { claudeProvider } from "./claude.js";
import { opencodeProvider } from "./opencode.js";

export const providers: Provider[] = [codexProvider, claudeProvider, opencodeProvider];

export function getProvider(id: string): Provider | undefined {
  return providers.find((p) => p.id === id);
}

// Fetch usage, refreshing OAuth on 401 (retry once) or proactively when the
// token is near expiry. Throws a sanitized error on failure. Never returns a
// snapshot with secrets — mapping works on the already-parsed JSON body.
export async function fetchAndMap(
  provider: Provider,
  cred: CredentialState,
  ctx: ProviderContext,
): Promise<MappedUsage> {
  let currentCred = cred;
  if (provider.refresh && provider.needsRefresh?.(currentCred)) {
    currentCred = await provider.refresh(currentCred, ctx);
  }
  let resp = await provider.fetchUsage(currentCred, ctx);
  if (resp.status === 401 && provider.refresh) {
    try {
      currentCred = await provider.refresh(currentCred, ctx);
      resp = await provider.fetchUsage(currentCred, ctx);
    } catch {
      // refresh failed; surface the original 401 below
    }
  }
  if (!resp.ok) {
    throw new Error(`${provider.id}: usage request failed (status ${resp.status})`);
  }
  return provider.mapUsage(resp, currentCred, ctx.now());
}
