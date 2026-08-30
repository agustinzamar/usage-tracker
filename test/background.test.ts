import { expect, test } from "bun:test";
import { backgroundArgs, backgroundLogPath } from "../src/background.js";

test("background args remove the detach flag and preserve the source entrypoint", () => {
  expect(backgroundArgs(["bun", "/app/src/index.ts", "--background"])).toEqual(["/app/src/index.ts"]);
  expect(backgroundArgs(["/app/usage-tracker", "-b"])).toEqual([]);
});

test("background log path is platform-appropriate", () => {
  expect(backgroundLogPath({ HOME: "/home/test" }, "linux")).toBe("/home/test/.local/state/usage-tracker/daemon.log");
  expect(backgroundLogPath({ LOCALAPPDATA: "C:/Users/test/AppData/Local" }, "win32", "C:/Users/test")).toBe(
    "C:/Users/test/AppData/Local/usage-tracker/daemon.log",
  );
});
