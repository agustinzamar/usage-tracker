import { expect, test } from "bun:test";
import { checksumForAsset, releaseAsset } from "../src/upgrade.js";

test("release assets map supported platforms", () => {
  expect(releaseAsset("linux", "x64")).toBe("usage-tracker-linux-x64");
  expect(releaseAsset("darwin", "arm64")).toBe("usage-tracker-darwin-arm64");
  expect(releaseAsset("win32", "x64")).toBe("usage-tracker-windows-x64.exe");
  expect(() => releaseAsset("linux", "ia32")).toThrow("unsupported platform");
});

test("checksum lookup requires an exact asset and valid SHA256", () => {
  const hash = "a".repeat(64);
  const manifest = `${hash}  usage-tracker-linux-x64\n${"b".repeat(64)}  other`;
  expect(checksumForAsset(manifest, "usage-tracker-linux-x64")).toBe(hash);
  expect(checksumForAsset(manifest, "usage-tracker-darwin-x64")).toBeNull();
  expect(checksumForAsset(`not-a-hash  usage-tracker-linux-x64`, "usage-tracker-linux-x64")).toBeNull();
});
