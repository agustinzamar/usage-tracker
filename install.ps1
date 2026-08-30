# install.ps1 — Install usage-tracker from GitHub Releases.
#
# Detects architecture, downloads the correct binary, verifies SHA256SUMS,
# and installs to a user-local directory (no admin required).
#
# Usage:
#   irm https://raw.githubusercontent.com/agustinzamar/usage-tracker/main/install.ps1 | iex
#   .\install.ps1 -Version 0.2.0
#   .\install.ps1 -InstallDir C:\custom\path

param(
    [string]$Version = "",
    [string]$InstallDir = "$env:USERPROFILE\.local\bin"
)

$ErrorActionPreference = "Stop"
$Repo = "agustinzamar/usage-tracker"
$Binary = "usage-tracker"

# ── Platform detection ─────────────────────────────────────────────────────
$arch = if ([Environment]::Is64BitOperatingSystem) { "x64" } else {
    Write-Error "Error: 32-bit systems are not supported"; exit 1
}
$platform = "windows-$arch"
$asset = "$Binary-$platform.exe"
$sumsAsset = "SHA256SUMS"

# ── Resolve version ────────────────────────────────────────────────────────
if (-not $Version) {
    Write-Host "Resolving latest release..."
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest"
    $Version = $release.tag_name -replace '^v', ''
}
$tag = "v$Version"

Write-Host "Platform:  $platform"
Write-Host "Version:   $Version"
Write-Host "Asset:     $asset"

# ── Create temp dir ────────────────────────────────────────────────────────
$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ([System.IO.Path]::GetRandomFileName())
New-Item -ItemType Directory -Path $tmpDir | Out-Null

try {
    # ── Download binary and checksums ──────────────────────────────────────
    $downloadUrl = "https://github.com/$Repo/releases/download/$tag/$asset"
    $sumsUrl = "https://github.com/$Repo/releases/download/$tag/$sumsAsset"

    Write-Host "Downloading $asset..."
    Invoke-WebRequest -Uri $downloadUrl -OutFile (Join-Path $tmpDir $asset) -UseBasicParsing

    Write-Host "Downloading SHA256SUMS..."
    try {
        Invoke-WebRequest -Uri $sumsUrl -OutFile (Join-Path $tmpDir $sumsAsset) -UseBasicParsing
    } catch {
        Write-Error "Error: failed to download SHA256SUMS (mandatory verification): $_"
        exit 1
    }

    # ── Verify checksum (mandatory, fail-closed) ───────────────────────────
    $sumsContent = Get-Content (Join-Path $tmpDir $sumsAsset) -Raw
    $escapedAsset = [regex]::Escape($asset)
    $line = ($sumsContent -split "`n") | Where-Object { $_ -match " $escapedAsset$" } | Select-Object -First 1
    if (-not $line) {
        Write-Error "Error: $asset not found in SHA256SUMS"; exit 1
    }
    $expected = ($line -split '\s+')[0]
    $actual = (Get-FileHash -Path (Join-Path $tmpDir $asset) -Algorithm SHA256).Hash.ToLower()
    if ($expected -ne $actual) {
        Write-Error "Error: SHA256 mismatch`n  expected: $expected`n  actual:   $actual"
        exit 1
    }
    Write-Host "SHA256 verified: $actual"

    # ── Install ────────────────────────────────────────────────────────────
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    Copy-Item -Path (Join-Path $tmpDir $asset) -Destination (Join-Path $InstallDir "$Binary.exe") -Force

    Write-Host ""
    Write-Host "Installed $Binary v$Version to $InstallDir\$Binary.exe"

    # Check if dir is on PATH
    $userPath = [Environment]::GetEnvironmentVariable("PATH", "User")
    if ($userPath -notlike "*$InstallDir*") {
        Write-Host ""
        Write-Host "NOTE: $InstallDir is not on your PATH."
        Write-Host "Add it with:"
        Write-Host "  [Environment]::SetEnvironmentVariable('PATH', `"`$env:PATH;$InstallDir`", 'User')"
    }
} finally {
    Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
}
