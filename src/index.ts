// usage-tracker entry point: wire config, store, server, and scheduler.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "./config.js";
import { SnapshotStore } from "./store.js";
import { providers } from "./providers/index.js";
import { createServer } from "./server.js";
import { startScheduler } from "./scheduler.js";
import { log } from "./log.js";
import { removeBackgroundPidFile } from "./background.js";

const here = dirname(fileURLToPath(import.meta.url));
// Version is injected at build time via `process.env.UT_VERSION` (see
// scripts/build.mjs); the runtime file read is a fallback for `bun run start`.
const version: string = (() => {
  const injected = process.env.UT_VERSION;
  if (injected) return injected;
  try {
    const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

const config = resolveConfig();

if (process.argv[2] === "-h" || process.argv[2] === "--help") {
  console.log(`usage-tracker — poll provider quotas and serve a local HTTP API

Usage:
  usage-tracker           Start the daemon in foreground
  usage-tracker start     Start the daemon in background
  usage-tracker stop      Stop the background daemon
  usage-tracker restart   Restart the background daemon
  usage-tracker -b        Start the daemon in background
  usage-tracker --background
                          Start the daemon in background
  usage-tracker usage     Print the current quota summary
  usage-tracker usage --json
                         Print the summary as JSON
  usage-tracker upgrade   Upgrade the standalone binary
  usage-tracker -h        Show this help
  usage-tracker --help    Show this help

Configuration is set with UT_* environment variables. See README.md for details.`);
  process.exit(0);
}

if (process.argv[2] === "upgrade") {
  const { upgrade } = await import("./upgrade.js");
  try {
    await upgrade(version);
    process.exit(0);
  } catch (err) {
    console.error(`usage-tracker: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

if (process.argv[2] === "start" || process.argv[2] === "-b" || process.argv[2] === "--background") {
  const { startBackground } = await import("./background.js");
  try {
    const { pid, logPath } = startBackground();
    console.log(`usage-tracker started in background (pid ${pid})`);
    console.log(`logs: ${logPath}`);
    process.exit(0);
  } catch (err) {
    console.error(`usage-tracker: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

if (process.argv[2] === "stop") {
  const { stopBackground } = await import("./background.js");
  try {
    const result = await stopBackground();
    if (result.status === "invalid") throw new Error("invalid daemon PID file; refusing to stop any process");
    if (result.status === "unidentified") throw new Error(`refusing to stop unidentified process (pid ${result.pid})`);
    if (result.status === "timeout") throw new Error(`daemon pid ${result.pid} did not exit after SIGTERM`);
    if (result.status === "not-running") console.log("usage-tracker: daemon is not running");
    else if (result.status === "stale") console.log(`usage-tracker: removed stale PID file (pid ${result.pid})`);
    else console.log(`usage-tracker stopped (pid ${result.pid})`);
    process.exit(0);
  } catch (err) {
    console.error(`usage-tracker: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

if (process.argv[2] === "restart") {
  const { startBackground, stopBackground } = await import("./background.js");
  try {
    const result = await stopBackground();
    if (result.status === "invalid") throw new Error("invalid daemon PID file; refusing to stop any process");
    if (result.status === "unidentified") throw new Error(`refusing to stop unidentified process (pid ${result.pid})`);
    if (result.status === "timeout") throw new Error(`daemon pid ${result.pid} did not exit after SIGTERM`);
    const { pid, logPath } = startBackground();
    console.log(`usage-tracker started in background (pid ${pid})`);
    console.log(`logs: ${logPath}`);
    process.exit(0);
  } catch (err) {
    console.error(`usage-tracker: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

// CLI subcommand: `usage-tracker usage` queries the running daemon's summary
// instead of starting a new daemon.
if (process.argv[2] === "usage") {
  const { printSummary } = await import("./cli.js");
  await printSummary(config, process.argv[3] === "--json");
  process.exit(0);
}

const store = new SnapshotStore(config.dbPath, config.historyLimit);
const startTime = Date.now();
const server = createServer({ store, providers, startTime, version, host: config.host, port: config.port, apiToken: config.apiToken });

const scheduler = startScheduler(providers, config, store);

log.info(`usage-tracker v${version} listening on http://${config.host}:${config.port}`);
log.info(`db: ${config.dbPath} | poll: ${config.pollIntervalMs}ms | timeout: ${config.requestTimeoutMs}ms`);
log.info(`api auth: ${config.apiToken ? "enabled" : "disabled"}`);

// Per-provider credential diagnostics. Only presence/absence and a source label
// are logged; token material and credential paths are never logged.
for (const provider of providers) {
  const cred = provider.loadCredentials(config);
  if (cred) {
    const at = cred.source.type === "env" ? "env" : cred.source.type === "keychain" ? "macOS Keychain" : "credential file";
    log.info(`${provider.id}: credentials found (${at})`);
  } else {
    log.info(`${provider.id}: no credentials found`);
  }
}

function shutdown(signal: string): void {
  log.info(`received ${signal}, shutting down`);
  scheduler.stop();
  server.stop();
  store.close();
  // Only the detached daemon owns this file; foreground runs leave it alone.
  removeBackgroundPidFile();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
