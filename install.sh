#!/usr/bin/env bash
# install.sh — install usage-tracker from GitHub Releases.
#
# Detects OS/arch, downloads the correct binary, verifies SHA256SUMS,
# and installs to ~/.local/bin (user-local, no root required).
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/agustinzamar/usage-tracker/main/install.sh | bash
#   curl -fsSL ... | bash -s -- --version 0.2.0
#   curl -fsSL ... | bash -s -- --dir /custom/path

set -euo pipefail

REPO="agustinzamar/usage-tracker"
BINARY="usage-tracker"
VERSION=""
INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/bin}"

usage() {
  cat <<EOF
Usage: install.sh [OPTIONS]

Options:
  --version VER   Install a specific version (default: latest release)
  --dir DIR       Install directory (default: ~/.local/bin)
  -h, --help      Show this help

Examples:
  curl -fsSL https://raw.githubusercontent.com/$REPO/main/install.sh | bash
  curl -fsSL ... | bash -s -- --version 0.2.0
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1"; usage; exit 1 ;;
  esac
done

# ── Platform detection ─────────────────────────────────────────────────────
detect_platform() {
  local os arch

  case "$(uname -s)" in
    Linux*)  os="linux" ;;
    Darwin*) os="darwin" ;;
    *)       echo "Error: unsupported OS $(uname -s)" >&2; exit 1 ;;
  esac

  case "$(uname -m)" in
    x86_64|amd64)  arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *)             echo "Error: unsupported architecture $(uname -m)" >&2; exit 1 ;;
  esac

  echo "${os}-${arch}"
}

# ── Resolve version (robust, minimal JSON handling) ───────────────────────
if [[ -z "$VERSION" ]]; then
  echo "Resolving latest release..."

  resolve_latest_version() {
    local api_url="https://api.github.com/repos/$REPO/releases/latest"

    # Prefer jq/python3 for correct JSON parsing when available
    if command -v jq >/dev/null 2>&1; then
      local json
      if ! json=$(curl -fsSL "$api_url"); then return 1; fi
      local tag
      tag=$(echo "$json" | jq -r '.tag_name // empty')
      if [[ -z "$tag" ]]; then return 1; fi
      echo "${tag#v}"
      return 0
    elif command -v python3 >/dev/null 2>&1; then
      local json
      if ! json=$(curl -fsSL "$api_url"); then return 1; fi
      local tag
      tag=$(echo "$json" | python3 -c 'import sys,json; d=json.load(sys.stdin); t=d.get("tag_name",""); print(t[1:] if t.startswith("v") else t)' 2>/dev/null)
      if [[ -z "$tag" ]]; then return 1; fi
      echo "$tag"
      return 0
    else
      # Fallback without JSON parsing: follow GitHub's redirect for /releases/latest
      local effective
      if ! effective=$(curl -fsSL -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest"); then
        return 1
      fi
      local tag="${effective##*/}"
      if [[ -z "$tag" ]]; then return 1; fi
      echo "${tag#v}"
      return 0
    fi
  }

  if ! VERSION=$(resolve_latest_version); then
    echo "Error: could not determine latest version" >&2; exit 1
  fi
  VERSION=$(echo "$VERSION" | tr -d '[:space:]')
  if [[ -z "$VERSION" ]]; then
    echo "Error: could not determine latest version" >&2; exit 1
  fi
fi

# Strip leading v if present
VERSION="${VERSION#v}"

PLATFORM=$(detect_platform)
ASSET="${BINARY}-${PLATFORM}"
SUMS_ASSET="SHA256SUMS"
TAG="v${VERSION}"
DOWNLOAD_URL="https://github.com/$REPO/releases/download/${TAG}/${ASSET}"
SUMS_URL="https://github.com/$REPO/releases/download/${TAG}/${SUMS_ASSET}"

echo "Platform:  ${PLATFORM}"
echo "Version:   ${VERSION}"
echo "Asset:     ${ASSET}"

# ── Create temp dir ────────────────────────────────────────────────────────
TMPDIR_INSTALL=$(mktemp -d)
trap 'rm -rf "$TMPDIR_INSTALL"' EXIT

# ── Download binary and checksums ──────────────────────────────────────────
echo "Downloading ${ASSET}..."
if ! curl -fSL -o "${TMPDIR_INSTALL}/${ASSET}" "$DOWNLOAD_URL"; then
  echo "Error: failed to download ${ASSET} (version ${VERSION} may not exist for ${PLATFORM})" >&2
  exit 1
fi

echo "Downloading SHA256SUMS..."
if ! curl -fSL -o "${TMPDIR_INSTALL}/${SUMS_ASSET}" "$SUMS_URL"; then
  echo "Error: failed to download SHA256SUMS (mandatory verification)" >&2
  exit 1
fi

# ── Verify checksum (mandatory, fail-closed) ───────────────────────────────
EXPECTED=$(grep -F " ${ASSET}" "${TMPDIR_INSTALL}/${SUMS_ASSET}" | awk '{print $1}' || true)
if [[ -z "$EXPECTED" ]]; then
  echo "Error: ${ASSET} not found in SHA256SUMS" >&2; exit 1
fi

# Portable SHA256: sha256sum on Linux, shasum on macOS
if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL=$(cd "$TMPDIR_INSTALL" && sha256sum "${ASSET}" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL=$(cd "$TMPDIR_INSTALL" && shasum -a 256 "${ASSET}" | awk '{print $1}')
else
  echo "Error: no SHA256 tool found (need sha256sum or shasum)" >&2; exit 1
fi

if [[ "$EXPECTED" != "$ACTUAL" ]]; then
  echo "Error: SHA256 mismatch" >&2
  echo "  expected: $EXPECTED" >&2
  echo "  actual:   $ACTUAL" >&2
  exit 1
fi
echo "SHA256 verified: ${ACTUAL}"

# ── Install ────────────────────────────────────────────────────────────────
mkdir -p "$INSTALL_DIR"
install -m 755 "${TMPDIR_INSTALL}/${ASSET}" "${INSTALL_DIR}/${BINARY}"

echo ""
echo "Installed ${BINARY} v${VERSION} to ${INSTALL_DIR}/${BINARY}"

# Check if dir is on PATH
if [[ ":$PATH:" != *":${INSTALL_DIR}:"* ]]; then
  echo ""
  echo "NOTE: ${INSTALL_DIR} is not on your PATH."
  echo "Add this to your shell profile:"
  echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
fi
