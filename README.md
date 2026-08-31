# usage-tracker

A headless daemon that reuses the existing sessions of **Codex CLI**, **Claude Code**,
and **OpenCode Go**, polls their usage/quota endpoints on a configurable interval, and
exposes the latest snapshot over a minimal read-only HTTP API for future CLI/TUI/UI clients.

Built with **Bun + TypeScript**. No external runtime dependencies (uses `Bun.serve`,
`bun:sqlite`, `fetch`, and `fs` only).

## Setup

```bash
bun install        # installs typescript + @types/bun (dev only)
bun run start      # run the daemon (foreground)
bun run dev        # run with --watch
bun run build      # compile a standalone binary to bin/usage-tracker
bun test           # unit tests (mock fetch + temp credentials)
bun run typecheck  # tsc --noEmit
```

## Install from GitHub Releases

Pre-built binaries are available for Linux (x64/arm64), macOS (x64/arm64), and Windows (x64)
on the [Releases](https://github.com/agustinzamar/usage-tracker/releases) page.

**Linux / macOS:**

```bash
curl -fsSL https://raw.githubusercontent.com/agustinzamar/usage-tracker/main/install.sh | bash
# or a specific version:
curl -fsSL ... | bash -s -- --version 0.2.0
```

Installs to `~/.local/bin` by default. SHA256 checksums are verified automatically.

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/agustinzamar/usage-tracker/main/install.ps1 | iex
# or a specific version:
.\install.ps1 -Version 0.2.0
```

Installs to `~\.local\bin` by default.

## Standalone binary

`bun run build` produces a self-contained executable at `bin/usage-tracker` (no separate
Bun install needed on the target machine). Run it directly:

```bash
./bin/usage-tracker
```

### Cross-compilation

Build for a specific platform without needing that OS/arch:

```bash
bun run build -- --target=bun-darwin-arm64 --outfile=bin/usage-tracker-mac-arm64
bun run build -- --target=bun-linux-arm64  --outfile=bin/usage-tracker-linux-arm64
bun run build -- --target=bun-windows-x64  --outfile=bin/usage-tracker.exe
```

Supported targets: `bun-linux-x64`, `bun-linux-arm64`, `bun-darwin-x64`,
`bun-darwin-arm64`, `bun-windows-x64`.

With the daemon running, query the key quota windows from the same binary:

```bash
./bin/usage-tracker usage
```

For TUI/UI consumers, request the same `/v1/summary` payload as JSON. The command
writes only valid JSON to stdout; operational errors remain on stderr:

```bash
./bin/usage-tracker usage --json
```

The standalone binary runs in the foreground with no command. Use `start` to
launch a detached daemon, `stop` to terminate the daemon with `SIGTERM`, and
`restart` to run both commands in order:

```bash
./bin/usage-tracker start
./bin/usage-tracker stop
./bin/usage-tracker restart
```

The `-b` and `--background` flags remain compatible aliases for `start`:

```bash
./bin/usage-tracker --background
./bin/usage-tracker -b
```

The daemon writes output to `~/.local/state/usage-tracker/daemon.log` and its
PID to `~/.local/state/usage-tracker/daemon.pid` on Linux/macOS. On Windows,
both files are under `%LOCALAPPDATA%\usage-tracker`. The runtime directory is
created with mode `0700`; the log and PID files use mode `0600`. `stop` removes
an obsolete PID file and refuses to signal a process it cannot identify. These
commands manage only the usage-tracker process; they do not manage systemd,
launchd, or another service manager.

Upgrade an installed standalone binary from the latest verified GitHub Release:

```bash
./bin/usage-tracker upgrade
```

`upgrade` verifies `SHA256SUMS` before replacing the executable. It is intended for
standalone binaries; source installs should use the normal release installer.

The daemon reads credentials from each CLI's standard location. No credentials = that
provider reports `not configured`; the others keep working.

- **Codex**: set `UT_CODEX_AUTH_DIR` (or `CODEX_HOME`) to pin a single `auth.json`
  directory. Without it, the daemon searches `~/.config/codex/auth.json` then
  `~/.codex/auth.json` and uses the first file with a usable OAuth token.
- **Claude Code**: the live `.credentials.json` uses camelCase
  (`claudeAiOauth.accessToken` etc.). On Linux it is preferred; on macOS the
  daemon checks the Keychain first and then the file. `CLAUDE_CODE_OAUTH_TOKEN`
  is used only when no persisted credential is available, as-is and **never
  written to disk or refreshed** (and never logged).

## Configuration (environment variables)

All optional, with sensible defaults:

| Variable | Default | Meaning |
| --- | --- | --- |
| `UT_HOST` | `127.0.0.1` | Bind address (loopback by default) |
| `UT_PORT` | `8787` | HTTP port |
| `UT_POLL_INTERVAL_MS` | `300000` | Poll interval (5 min) |
| `UT_REQUEST_TIMEOUT_MS` | `10000` | Per-request timeout |
| `UT_DB_PATH` | `~/.local/share/usage-tracker/usage-tracker.db` | SQLite file (0600) |
| `UT_HISTORY_LIMIT` | `100` | Bounded history rows per provider |
| `UT_CODEX_AUTH_DIR` | `$CODEX_HOME` (single override) → search `~/.config/codex/auth.json` then `~/.codex/auth.json` | Codex `auth.json` dir |
| `CLAUDE_CODE_OAUTH_TOKEN` | _(unset)_ | Env-sourced Claude token; used as-is, never persisted or refreshed |
| `UT_CLAUDE_AUTH_DIR` | `$CLAUDE_CONFIG_DIR` → `~/.claude` | Claude `.credentials.json` dir |
| `UT_OPENCODE_DATA_DIR` | `$OPENCODE_DATA_DIR` → `~/.local/share/opencode` | OpenCode `auth.json` dir |
| `UT_LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `UT_API_TOKEN` | _(unset)_ | Optional bearer token; when set, all endpoints require `Authorization: Bearer <token>` |

## HTTP API (read-only)

- `GET /health` — daemon status, uptime, per-provider ok/stale/error.
- `GET /v1/quotas` — latest snapshot per provider (provider registration order).
- `GET /v1/quotas/:provider` — single provider (`codex`, `claude`, `opencode`); `404` if unknown or no snapshot.
- `GET /v1/summary` — session, weekly, monthly, and Claude Sonnet usage percentages with reset times.

### Example

```bash
curl http://127.0.0.1:8787/v1/quotas/codex
```

```json
{
  "provider": "codex",
  "plan": "Pro 5x",
  "windows": [
    { "label": "Session", "usedPercent": 42, "resetsAt": "2026-...", "periodMs": 18000000 },
    { "label": "Weekly",  "usedPercent": 10, "resetsAt": "2026-...", "periodMs": 604800000 },
    { "label": "Credits", "used": 100, "unit": "count" }
  ],
  "fetchedAt": "2026-...",
  "stale": false,
  "error": null,
  "extra": { "credits": { "usd": 4, "count": 100 } }
}
```

## Release

Push a version tag to trigger the release workflow:

```bash
git tag v0.2.0
git push origin v0.2.0
```

This builds binaries for all supported platforms, computes SHA256SUMS, and publishes
a GitHub Release with the artifacts. The install scripts download from these releases.

## systemd user service

`~/.config/systemd/user/usage-tracker.service`:

```ini
[Unit]
Description=usage-tracker daemon
After=network-online.target

[Service]
ExecStart=%h/.bun/bin/bun run /path/to/usage-tracker/src/index.ts
Restart=on-failure
Environment=UT_HOST=127.0.0.1 UT_PORT=8787

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now usage-tracker
```

## Security

- Binds loopback by default; tokens never enter SQLite, logs, or the API.
- Credential files are written atomically (temp + rename, `0600`); token rotation uses
  compare-before-write so a concurrent CLI edit is never clobbered, and unknown JSON
  fields are preserved.
- Public errors are sanitized (no secrets).

## Limitations

- The Codex/Claude/OpenCode Go usage endpoints are **not officially documented**; this
  tracks the request/response shapes used by OpenUsage and may need adjustment if a CLI
  changes its contract.
- **OpenCode Go** uses the `opencode-go` key and the Zen Go endpoint
  (`https://opencode.ai/zen/go/v1/usage`). It is distinct from OpenCode's own BYO/self-hosted
  usage and from the OpenCode (TypeScript) product; only the Go-backed subscription path is supported.
- OAuth refresh is best-effort: the credential stores provide no true compare-and-swap, so
  concurrent CLI writes are avoided by re-reading before writing, not guaranteed.
- The HTTP API is open on loopback by default. Set `UT_API_TOKEN` to require a
  bearer token on every endpoint; otherwise bind to loopback or front it with a
  proxy when exposing beyond localhost.
