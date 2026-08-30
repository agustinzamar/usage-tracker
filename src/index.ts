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

const here = dirname(fileURLToPath(import.meta.url));
const version: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

const config = resolveConfig();
const store = new SnapshotStore(config.dbPath, config.historyLimit);
const startTime = Date.now();
const server = createServer({ store, providers, startTime, version, host: config.host, port: config.port });

const scheduler = startScheduler(providers, config, store);

log.info(`usage-tracker v${version} listening on http://${config.host}:${config.port}`);
log.info(`db: ${config.dbPath} | poll: ${config.pollIntervalMs}ms | timeout: ${config.requestTimeoutMs}ms`);

function shutdown(signal: string): void {
  log.info(`received ${signal}, shutting down`);
  scheduler.stop();
  server.stop();
  store.close();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
