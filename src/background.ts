import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";

interface PidRecord {
  pid: number;
  command: string[];
}

export interface BackgroundOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  execPath?: string;
  spawnProcess?: typeof spawn;
  killProcess?: typeof process.kill;
  identifyProcess?: (pid: number, command: readonly string[], platform: NodeJS.Platform) => boolean | null;
}

export type BackgroundStopResult =
  | { status: "stopped"; pid: number }
  | { status: "stale"; pid: number }
  | { status: "not-running" }
  | { status: "invalid" }
  | { status: "unidentified"; pid: number }
  | { status: "timeout"; pid: number };

export function backgroundArgs(argv: readonly string[]): string[] {
  return argv.slice(1).filter((arg) => !["--background", "-b", "start", "restart"].includes(arg));
}

export function backgroundLogPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = env.HOME ?? env.USERPROFILE ?? homedir(),
): string {
  const stateDir = platform === "win32" ? (env.LOCALAPPDATA ?? home) : (env.XDG_STATE_HOME ?? join(home, ".local", "state"));
  return join(stateDir, "usage-tracker", "daemon.log");
}

export function backgroundPidPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = env.HOME ?? env.USERPROFILE ?? homedir(),
): string {
  return join(dirname(backgroundLogPath(env, platform, home)), "daemon.pid");
}

export function startBackground(argv: readonly string[] = process.argv, options: BackgroundOptions = {}): { pid: number; logPath: string; pidPath: string } {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const logPath = backgroundLogPath(env, platform, home);
  const pidPath = backgroundPidPath(env, platform, home);
  const execPath = options.execPath ?? process.execPath;
  const childArgs = backgroundArgs(argv);
  const killProcess = options.killProcess ?? process.kill;

  ensureStateDirectory(dirname(logPath));
  const existing = readPidFile(pidPath);
  if (existing.present) {
    if (!existing.record) {
      unlinkPidFile(pidPath);
    } else {
      const alive = processAlive(existing.record.pid, killProcess);
      if (alive === true) {
        const identified = identifyProcess(existing.record, platform, options);
        if (identified === true) throw new Error(`daemon is already running (pid ${existing.record.pid})`);
        throw new Error(`refusing to use PID file for an unidentified process (pid ${existing.record.pid})`);
      }
      if (alive === null) throw new Error(`cannot determine whether daemon pid ${existing.record.pid} is running`);
      unlinkPidFile(pidPath);
    }
  }

  const logFd = openSync(logPath, "a", 0o600);
  try {
    chmodSync(logPath, 0o600);
    const spawnProcess = options.spawnProcess ?? spawn;
    const child = spawnProcess(execPath, childArgs, {
      detached: true,
      env,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
    if (!child.pid) throw new Error("background daemon did not start");

    try {
      writePidFile(pidPath, { pid: child.pid, command: [execPath, ...childArgs] });
    } catch (err) {
      try {
        killProcess(child.pid, "SIGTERM");
      } catch {
        // The child is best-effort cleanup after a failed PID-file write.
      }
      throw err;
    }
    child.unref();
    return { pid: child.pid, logPath, pidPath };
  } finally {
    closeSync(logFd);
  }
}

export async function stopBackground(options: BackgroundOptions = {}): Promise<BackgroundStopResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const pidPath = backgroundPidPath(env, platform, home);
  const pidFile = readPidFile(pidPath);
  if (!pidFile.present) return { status: "not-running" };
  if (!pidFile.record) return { status: "invalid" };

  const record = pidFile.record;
  const killProcess = options.killProcess ?? process.kill;
  const alive = processAlive(record.pid, killProcess);
  if (alive === false) {
    removePidFileIfSame(pidPath, record);
    return { status: "stale", pid: record.pid };
  }
  if (alive === null || identifyProcess(record, platform, options) !== true) {
    return { status: "unidentified", pid: record.pid };
  }

  try {
    killProcess(record.pid, "SIGTERM");
  } catch (err) {
    if (errorCode(err) === "ESRCH") {
      removePidFileIfSame(pidPath, record);
      return { status: "stale", pid: record.pid };
    }
    throw new Error(`could not stop daemon pid ${record.pid}: ${errorMessage(err)}`);
  }

  if (!(await waitForExit(record.pid, killProcess))) return { status: "timeout", pid: record.pid };
  removePidFileIfSame(pidPath, record);
  return { status: "stopped", pid: record.pid };
}

export function removeBackgroundPidFile(pid = process.pid, options: BackgroundOptions = {}): void {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const pidPath = backgroundPidPath(env, platform, home);
  const pidFile = readPidFile(pidPath);
  if (pidFile.record?.pid === pid) unlinkPidFile(pidPath);
}

function ensureStateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

function writePidFile(path: string, record: PidRecord): void {
  writeFileSync(path, `${JSON.stringify(record)}\n`, { flag: "wx", mode: 0o600 });
  chmodSync(path, 0o600);
}

function readPidFile(path: string): { present: boolean; record: PidRecord | null } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (errorCode(err) === "ENOENT") return { present: false, record: null };
    throw err;
  }

  try {
    const value = JSON.parse(text) as Partial<PidRecord>;
    const pid = value.pid;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || !Array.isArray(value.command) || value.command.length === 0) {
      return { present: true, record: null };
    }
    if (!value.command.every((arg): arg is string => typeof arg === "string")) {
      return { present: true, record: null };
    }
    return { present: true, record: { pid, command: value.command } };
  } catch {
    return { present: true, record: null };
  }
}

function unlinkPidFile(path: string): void {
  try {
    unlinkSync(path);
  } catch (err) {
    if (errorCode(err) !== "ENOENT") throw err;
  }
}

function removePidFileIfSame(path: string, record: PidRecord): void {
  const current = readPidFile(path).record;
  if (current && current.pid === record.pid && sameCommand(current.command, record.command)) unlinkPidFile(path);
}

function processAlive(pid: number, killProcess: typeof process.kill): boolean | null {
  try {
    killProcess(pid, 0);
    return true;
  } catch (err) {
    if (errorCode(err) === "ESRCH") return false;
    return null;
  }
}

function identifyProcess(record: PidRecord, platform: NodeJS.Platform, options: BackgroundOptions): boolean | null {
  if (options.identifyProcess) return options.identifyProcess(record.pid, record.command, platform);
  const actual = processCommand(record.pid, platform);
  if (!actual) return null;
  if (platform === "win32" || platform === "darwin") return executableName(actual[0]) === executableName(record.command[0]);
  return actual.length === record.command.length && actual.every((arg, index) => arg === record.command[index]);
}

function processCommand(pid: number, platform: NodeJS.Platform): string[] | null {
  if (platform === "linux") {
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
      return command.length > 0 ? command : null;
    } catch {
      return null;
    }
  }

  if (platform === "win32") {
    try {
      const result = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
      const output = typeof result.stdout === "string" ? result.stdout : "";
      const match = output.match(/^"([^"]+)"/m);
      return match ? [match[1]] : null;
    } catch {
      return null;
    }
  }

  try {
    const result = spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" });
    const output = typeof result.stdout === "string" ? result.stdout.trim() : "";
    return result.status === 0 && output ? [output] : null;
  } catch {
    return null;
  }
}

function executableName(path: string): string {
  return basename(path).replace(/\.exe$/i, "").toLowerCase();
}

function sameCommand(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((arg, index) => arg === b[index]);
}

async function waitForExit(pid: number, killProcess: typeof process.kill): Promise<boolean> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const alive = processAlive(pid, killProcess);
    if (alive === false) return true;
    if (alive === null) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return processAlive(pid, killProcess) === false;
}

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err ? String(err.code) : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
