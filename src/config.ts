// Configuration resolved from environment variables, with sensible defaults.
// All values are read once at startup; the daemon does not hot-reload config.

export interface Config {
  host: string; // bind address
  port: number;
  pollIntervalMs: number;
  requestTimeoutMs: number;
  dbPath: string;
  // credential path overrides (fall back to each CLI's standard location)
  codexAuthDir?: string; // dir containing auth.json
  claudeAuthDir?: string; // dir containing .credentials.json
  opencodeDataDir?: string; // data dir containing auth.json
  historyLimit: number; // capped rows per provider in history table
  apiToken?: string; // optional bearer token protecting the HTTP API
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function strEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveHome(p: string): string {
  if (p.startsWith("~")) {
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    return home ? p.replace(/^~/, home) : p;
  }
  return p;
}

export function resolveConfig(): Config {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";

  // `UT_CODEX_AUTH_DIR` / `CODEX_HOME` is a single override dir. When unset, the
  // codex provider searches `~/.config/codex/auth.json` then `~/.codex/auth.json`.
  const codexAuthDirOverride = strEnv("UT_CODEX_AUTH_DIR") ?? strEnv("CODEX_HOME");
  const codexAuthDir = codexAuthDirOverride ? resolveHome(codexAuthDirOverride) : undefined;

  const claudeAuthDir =
    strEnv("UT_CLAUDE_AUTH_DIR") ??
    strEnv("CLAUDE_CONFIG_DIR") ??
    `${home}/.claude`;

  const opencodeDataDir =
    strEnv("UT_OPENCODE_DATA_DIR") ??
    strEnv("OPENCODE_DATA_DIR") ??
    (strEnv("XDG_DATA_HOME")
      ? `${resolveHome(strEnv("XDG_DATA_HOME")!)}/opencode`
      : `${home}/.local/share/opencode`);

  return {
    host: strEnv("UT_HOST") ?? "127.0.0.1",
    port: intEnv("UT_PORT", 8787),
    pollIntervalMs: intEnv("UT_POLL_INTERVAL_MS", 5 * 60 * 1000),
    requestTimeoutMs: intEnv("UT_REQUEST_TIMEOUT_MS", 10_000),
    dbPath: strEnv("UT_DB_PATH") ?? `${home}/.local/share/usage-tracker/usage-tracker.db`,
    codexAuthDir,
    claudeAuthDir: resolveHome(claudeAuthDir),
    opencodeDataDir: resolveHome(opencodeDataDir),
    historyLimit: intEnv("UT_HISTORY_LIMIT", 100),
    apiToken: strEnv("UT_API_TOKEN"),
  };
}
