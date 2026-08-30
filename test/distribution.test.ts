import { expect, test, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

describe("install.sh", () => {
  const script = readFileSync(
    join(import.meta.dir, "../install.sh"),
    "utf8",
  );

  test("has bash shebang", () => {
    expect(script.startsWith("#!/usr/bin/env bash\n")).toBe(true);
  });

  test("uses strict mode", () => {
    expect(script).toContain("set -euo pipefail");
  });

  test("detects Linux and macOS", () => {
    expect(script).toContain("Linux*");
    expect(script).toContain("Darwin*");
  });

  test("detects x64 and arm64 architectures", () => {
    expect(script).toContain("x86_64");
    expect(script).toContain("aarch64");
    expect(script).toContain("arm64");
  });

  test("downloads from GitHub Releases via REPO variable", () => {
    expect(script).toContain('REPO="agustinzamar/usage-tracker"');
    expect(script).toContain("github.com/$REPO/releases");
  });

  test("verifies SHA256 checksums", () => {
    // Must handle both Linux and macOS tools
    expect(script).toContain("sha256sum");
    expect(script).toContain("shasum -a 256");
    expect(script).toContain("SHA256 mismatch");
  });

  test("installs to ~/.local/bin by default", () => {
    expect(script).toContain("HOME/.local/bin");
  });

  test("supports --version and --dir flags", () => {
    expect(script).toContain("--version");
    expect(script).toContain("--dir");
  });

  test("cleans up temp directory", () => {
    expect(script).toContain("trap");
    expect(script).toContain("EXIT");
  });
});

describe("install.sh execution & invariants", () => {
  const script = readFileSync(join(import.meta.dir, "../install.sh"), "utf8");

  test("is valid bash syntax (bash -n)", () => {
    const result = spawnSync("bash", ["-n", join(import.meta.dir, "../install.sh")], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  test("does not use brittle grep|head|sed JSON parsing", () => {
    expect(script).not.toContain('grep \'"tag_name"\'');
    expect(script).not.toContain("| head -1 | sed");
  });

  test("fails closed if SHA256SUMS download fails", () => {
    expect(script).toContain("mandatory verification");
    expect(script).toContain("Error: failed to download SHA256SUMS");
    expect(script).not.toContain("skipping verification");
    expect(script).not.toContain('Warning: SHA256SUMS not available');
  });

  test("checksum verification is mandatory and unconditional", () => {
    // No else-branch that skips verification; grep should be followed by mandatory check
    expect(script).toContain("SHA256 verified:");
    // The install step must come AFTER verification (fail-closed ordering)
    const sumsPos = script.indexOf("Downloading SHA256SUMS");
    const installPos = script.indexOf("# ── Install");
    const verifyPos = script.indexOf("SHA256 verified:");
    expect(sumsPos).toBeGreaterThan(-1);
    expect(verifyPos).toBeGreaterThan(sumsPos);
    expect(installPos).toBeGreaterThan(verifyPos);
  });

  test("uses robust version resolution (jq/python3/redirect)", () => {
    expect(script).toContain("resolve_latest_version");
    expect(script).toContain("jq");
    expect(script).toContain("python3");
    expect(script).toContain("url_effective");
  });

  test("supports both sha256sum and shasum with fallback", () => {
    expect(script).toContain("command -v sha256sum");
    expect(script).toContain("command -v shasum");
    expect(script).toContain("no SHA256 tool found");
  });

  test("checksum matching uses literal grep -F", () => {
    expect(script).toContain('grep -F " ${ASSET}"');
  });

  test("--help exits 0 and prints usage", () => {
    const result = spawnSync("bash", [join(import.meta.dir, "../install.sh"), "--help"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stdout).toContain("--version");
  });

  test("unknown option exits non-zero", () => {
    const result = spawnSync("bash", [join(import.meta.dir, "../install.sh"), "--unknown-flag"], {
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
  });
});

describe("install.ps1", () => {
  const script = readFileSync(
    join(import.meta.dir, "../install.ps1"),
    "utf8",
  );

  test("downloads from GitHub Releases via Repo variable", () => {
    expect(script).toContain('$Repo = "agustinzamar/usage-tracker"');
    expect(script).toContain("github.com/$Repo/releases");
  });

  test("verifies SHA256 checksums", () => {
    expect(script).toContain("Get-FileHash");
    expect(script).toContain("SHA256");
  });

  test("installs to user-local directory by default", () => {
    expect(script).toContain("USERPROFILE\\.local\\bin");
  });

  test("supports -Version and -InstallDir params", () => {
    expect(script).toContain("param(");
    expect(script).toContain("$Version");
    expect(script).toContain("$InstallDir");
  });

  test("cleans up temp directory", () => {
    expect(script).toContain("finally");
    expect(script).toContain("Remove-Item");
  });
});

describe("install.ps1 invariants", () => {
  const script = readFileSync(join(import.meta.dir, "../install.ps1"), "utf8");

  test("uses literal regex via [regex]::Escape", () => {
    expect(script).toContain("[regex]::Escape");
    expect(script).toContain("$escapedAsset");
    expect(script).toContain('" $escapedAsset$"');
  });

  test("fails closed if SHA256SUMS download fails", () => {
    expect(script).not.toContain("skipping verification");
    expect(script).not.toContain("$sumsOk");
    expect(script).toContain("mandatory verification");
    expect(script).toContain("Error: failed to download SHA256SUMS");
  });

  test("checksum verification is unconditional", () => {
    // No conditional wrapper around verification
    expect(script).not.toContain("if ($sumsOk)");
    expect(script).toContain("SHA256 verified:");
  });

  test("does not use unescaped asset in regex", () => {
    expect(script).not.toContain('$_ -match " $asset$"');
  });
});

describe("release.yml", () => {
  const workflow = readFileSync(
    join(import.meta.dir, "../.github/workflows/release.yml"),
    "utf8",
  );

  test("triggers on version tags", () => {
    expect(workflow).toContain("tags:");
    expect(workflow).toContain('"v*"');
  });

  test("builds all five platform targets", () => {
    expect(workflow).toContain("bun-linux-x64");
    expect(workflow).toContain("bun-linux-arm64");
    expect(workflow).toContain("bun-darwin-x64");
    expect(workflow).toContain("bun-darwin-arm64");
    expect(workflow).toContain("bun-windows-x64");
  });

  test("computes SHA256SUMS", () => {
    expect(workflow).toContain("sha256sum");
    expect(workflow).toContain("SHA256SUMS");
  });

  test("creates GitHub Release with artifacts", () => {
    expect(workflow).toContain("softprops/action-gh-release");
    expect(workflow).toContain("generate_release_notes");
  });
});

describe("release.yml invariants & execution", () => {
  const workflow = readFileSync(join(import.meta.dir, "../.github/workflows/release.yml"), "utf8");

  test("Bun version is pinned to full semver, not '1'", () => {
    const match = workflow.match(/BUN_VERSION:\s*"([^"]+)"/);
    expect(match).not.toBeNull();
    const version = match![1];
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(version).not.toBe("1");
    expect(version).not.toBe("latest");
  });

  test("uses safe deterministic glob, not ls parsing", () => {
    expect(workflow).not.toContain("$(ls");
    expect(workflow).not.toContain("ls usage-tracker");
    expect(workflow).toContain("sha256sum usage-tracker-*");
    expect(workflow).toContain("LC_ALL=C sort");
  });

  test("artifact names match install script expectations", () => {
    const sh = readFileSync(join(import.meta.dir, "../install.sh"), "utf8");
    const ps1 = readFileSync(join(import.meta.dir, "../install.ps1"), "utf8");
    // install.sh builds asset as $BINARY-$PLATFORM where PLATFORM is os-arch
    expect(sh).toContain('ASSET="${BINARY}-${PLATFORM}"');
    // install.ps1 builds asset as $Binary-$platform.exe for windows
    expect(ps1).toContain('$asset = "$Binary-$platform.exe"');
    // workflow artifacts must cover all five
    const expectedArtifacts = [
      "usage-tracker-linux-x64",
      "usage-tracker-linux-arm64",
      "usage-tracker-darwin-x64",
      "usage-tracker-darwin-arm64",
      "usage-tracker-windows-x64.exe",
    ];
    for (const art of expectedArtifacts) {
      expect(workflow).toContain(art);
    }
  });

  test("repo identity is consistent across install scripts", () => {
    const sh = readFileSync(join(import.meta.dir, "../install.sh"), "utf8");
    const ps1 = readFileSync(join(import.meta.dir, "../install.ps1"), "utf8");
    for (const content of [sh, ps1]) {
      expect(content).toContain("agustinzamar/usage-tracker");
    }
    // workflow lives inside that repo and uses checkout; its artifact/release logic
    // implicitly targets the same repo — no hardcoded REPO string required
    expect(workflow).toContain("softprops/action-gh-release");
  });

  test("SHA256SUMS generation is sorted deterministically", () => {
    // Must pipe through sort to guarantee stable order regardless of glob expansion
    expect(workflow).toContain("sort");
    // Input must be the binary glob, not SHA256SUMS itself
    expect(workflow).toContain("sha256sum usage-tracker-*");
    // SHA256SUMS must be output redirection, not an input file to hash
    expect(workflow).not.toContain("sha256sum SHA256SUMS");
    expect(workflow).not.toContain("sha256sum *");
  });
});

describe("cross-platform distribution invariants", () => {
  test("all five Bun targets are documented consistently", () => {
    const readme = readFileSync(join(import.meta.dir, "../README.md"), "utf8");
    const workflow = readFileSync(join(import.meta.dir, "../.github/workflows/release.yml"), "utf8");
    const targets = [
      "bun-linux-x64",
      "bun-linux-arm64",
      "bun-darwin-x64",
      "bun-darwin-arm64",
      "bun-windows-x64",
    ];
    for (const t of targets) {
      expect(workflow).toContain(t);
    }
    // README cross-compilation section lists supported targets
    for (const t of targets) {
      expect(readme).toContain(t);
    }
  });

  test("install scripts and workflow agree on SHA256SUMS filename", () => {
    const sh = readFileSync(join(import.meta.dir, "../install.sh"), "utf8");
    const ps1 = readFileSync(join(import.meta.dir, "../install.ps1"), "utf8");
    const workflow = readFileSync(join(import.meta.dir, "../.github/workflows/release.yml"), "utf8");
    for (const content of [sh, ps1, workflow]) {
      expect(content).toContain("SHA256SUMS");
    }
  });

  test("install destinations remain user-local (no sudo/service)", () => {
    const sh = readFileSync(join(import.meta.dir, "../install.sh"), "utf8");
    const ps1 = readFileSync(join(import.meta.dir, "../install.ps1"), "utf8");
    expect(sh).toContain(".local/bin");
    expect(ps1).toContain(".local\\bin");
    expect(sh).not.toContain("sudo");
    expect(ps1).not.toContain("sudo");
    // Must not reference systemd/service installation
    expect(sh.toLowerCase()).not.toContain("systemd");
    expect(ps1.toLowerCase()).not.toContain("systemd");
  });
});
