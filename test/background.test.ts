import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backgroundArgs, backgroundLogPath, backgroundPidPath, startBackground, stopBackground } from "../src/background.js";
import { spawn } from "node:child_process";

test("background args remove control flags and preserve the source entrypoint", () => {
  expect(backgroundArgs(["bun", "/app/src/index.ts", "--background"])).toEqual(["/app/src/index.ts"]);
  expect(backgroundArgs(["/app/usage-tracker", "-b"])).toEqual([]);
  expect(backgroundArgs(["bun", "/app/src/index.ts", "start"])).toEqual(["/app/src/index.ts"]);
  expect(backgroundArgs(["bun", "/app/src/index.ts", "restart"])).toEqual(["/app/src/index.ts"]);
});

test("background log path is platform-appropriate", () => {
  expect(backgroundLogPath({ HOME: "/home/test" }, "linux")).toBe("/home/test/.local/state/usage-tracker/daemon.log");
  expect(backgroundLogPath({ LOCALAPPDATA: "C:/Users/test/AppData/Local" }, "win32", "C:/Users/test")).toBe(
    "C:/Users/test/AppData/Local/usage-tracker/daemon.log",
  );
});

test("background PID path sits beside the log", () => {
  expect(backgroundPidPath({ HOME: "/home/test" }, "linux")).toBe("/home/test/.local/state/usage-tracker/daemon.pid");
});

test("starting writes secure runtime files and preserves UT_* environment", () => {
  const home = mkdtempSync(join(tmpdir(), "usage-tracker-background-"));
  const env = { HOME: home, UT_API_TOKEN: "not-used-by-the-test" };
  const calls: { file: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const spawnProcess = ((file: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    calls.push({ file, args, env: options.env! });
    return { pid: 4242, unref() {} };
  }) as unknown as typeof spawn;

  const result = startBackground(["bun", "/app/src/index.ts", "start"], {
    env,
    execPath: "/usr/bin/bun",
    spawnProcess,
  });

  expect(calls).toEqual([
    {
      file: "/usr/bin/bun",
      args: ["/app/src/index.ts"],
      env,
    },
  ]);
  expect(JSON.parse(readFileSync(result.pidPath, "utf8"))).toEqual({
    pid: 4242,
    command: ["/usr/bin/bun", "/app/src/index.ts"],
  });
  expect(statSync(join(home, ".local", "state", "usage-tracker")).mode & 0o777).toBe(0o700);
  expect(statSync(result.logPath).mode & 0o777).toBe(0o600);
  expect(statSync(result.pidPath).mode & 0o777).toBe(0o600);
});

test("stop sends SIGTERM only to the identified daemon and removes its PID file", async () => {
  const home = mkdtempSync(join(tmpdir(), "usage-tracker-background-"));
  const env = { HOME: home };
  const spawnProcess = ((..._args: unknown[]) => ({ pid: 4243, unref() {} })) as unknown as typeof spawn;
  startBackground(["bun", "/app/src/index.ts", "start"], { env, execPath: "/usr/bin/bun", spawnProcess });

  let alive = true;
  const signals: (NodeJS.Signals | number | undefined)[] = [];
  const killProcess = ((pid: number, signal?: NodeJS.Signals | number) => {
    expect(pid).toBe(4243);
    signals.push(signal);
    if (signal === 0 && !alive) throw Object.assign(new Error("gone"), { code: "ESRCH" });
    if (signal === "SIGTERM") alive = false;
  }) as typeof process.kill;

  const result = await stopBackground({
    env,
    identifyProcess: () => true,
    killProcess,
  });

  expect(result.status).toBe("stopped");
  expect(signals).toEqual([0, "SIGTERM", 0]);
  expect(existsSync(backgroundPidPath(env, "linux"))).toBe(false);
});

test("stop removes a stale PID file without signaling another process", async () => {
  const home = mkdtempSync(join(tmpdir(), "usage-tracker-background-"));
  const env = { HOME: home };
  const spawnProcess = ((..._args: unknown[]) => ({ pid: 4244, unref() {} })) as unknown as typeof spawn;
  const started = startBackground(["bun", "/app/src/index.ts", "start"], { env, execPath: "/usr/bin/bun", spawnProcess });
  const signals: (NodeJS.Signals | number | undefined)[] = [];
  const killProcess = ((_pid: number, signal?: NodeJS.Signals | number) => {
    signals.push(signal);
    if (signal === 0) throw Object.assign(new Error("gone"), { code: "ESRCH" });
  }) as typeof process.kill;

  const result = await stopBackground({ env, killProcess });

  expect(result.status).toBe("stale");
  expect(signals).toEqual([0]);
  expect(existsSync(started.pidPath)).toBe(false);
});

test("stop leaves an unidentified live PID untouched", async () => {
  const home = mkdtempSync(join(tmpdir(), "usage-tracker-background-"));
  const env = { HOME: home };
  const spawnProcess = ((..._args: unknown[]) => ({ pid: 4245, unref() {} })) as unknown as typeof spawn;
  const started = startBackground(["bun", "/app/src/index.ts", "start"], { env, execPath: "/usr/bin/bun", spawnProcess });
  const signals: (NodeJS.Signals | number | undefined)[] = [];
  const killProcess = ((
    _pid: number,
    signal?: NodeJS.Signals | number,
  ) => {
    signals.push(signal);
  }) as unknown as typeof process.kill;

  const result = await stopBackground({ env, identifyProcess: () => false, killProcess });

  expect(result.status).toBe("unidentified");
  expect(signals).toEqual([0]);
  expect(existsSync(started.pidPath)).toBe(true);
});
