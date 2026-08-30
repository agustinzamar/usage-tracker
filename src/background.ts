import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";

export function backgroundArgs(argv: readonly string[]): string[] {
  return argv.slice(1).filter((arg) => arg !== "--background" && arg !== "-b");
}

export function backgroundLogPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = env.HOME ?? env.USERPROFILE ?? homedir(),
): string {
  const stateDir = platform === "win32" ? (env.LOCALAPPDATA ?? home) : (env.XDG_STATE_HOME ?? join(home, ".local", "state"));
  return join(stateDir, "usage-tracker", "daemon.log");
}

export function startBackground(argv: readonly string[] = process.argv): { pid: number; logPath: string } {
  const logPath = backgroundLogPath();
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  const logFd = openSync(logPath, "a", 0o600);
  try {
    chmodSync(logPath, 0o600);
    const child = spawn(process.execPath, backgroundArgs(argv), {
      detached: true,
      env: process.env,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
    if (!child.pid) throw new Error("background daemon did not start");
    child.unref();
    return { pid: child.pid, logPath };
  } finally {
    closeSync(logFd);
  }
}
