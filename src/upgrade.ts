import { chmodSync, lstatSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const REPO = "agustinzamar/usage-tracker";
const RELEASES_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const BINARY = "usage-tracker";

export interface UpgradeOptions {
  fetchImpl?: typeof fetch;
  executablePath?: string;
  processPlatform?: NodeJS.Platform;
  processArch?: typeof process.arch;
}

export function releaseAsset(platform: NodeJS.Platform = process.platform, arch: typeof process.arch = process.arch): string {
  const os = platform === "darwin" || platform === "linux" ? platform : platform === "win32" ? "windows" : null;
  const cpu = arch === "x64" ? "x64" : arch === "arm64" ? "arm64" : null;
  if (!os || !cpu) throw new Error(`unsupported platform: ${platform}/${arch}`);
  return `${BINARY}-${os}-${cpu}${os === "windows" ? ".exe" : ""}`;
}

export function checksumForAsset(manifest: string, asset: string): string | null {
  for (const line of manifest.split(/\r?\n/)) {
    const match = line.match(/^\s*([0-9a-fA-F]{64})\s+(?:\*)?(.+?)\s*$/);
    if (match && match[2] === asset) return match[1].toLowerCase();
  }
  return null;
}

export async function upgrade(currentVersion: string, options: UpgradeOptions = {}): Promise<void> {
  const executablePath = standaloneExecutable(options.executablePath ?? process.execPath);
  const fetchImpl = options.fetchImpl ?? fetch;
  const asset = releaseAsset(options.processPlatform, options.processArch);
  const release = await fetchJson(fetchImpl, RELEASES_URL, "latest release");
  const version = normalizeVersion(release?.tag_name);
  if (!version) throw new Error("latest release has an invalid version");

  if (normalizeVersion(currentVersion) === version) {
    console.log(`usage-tracker is already up to date (v${version})`);
    return;
  }

  const tag = `v${version}`;
  const baseUrl = `https://github.com/${REPO}/releases/download/${tag}`;
  const binaryBytes = await download(fetchImpl, `${baseUrl}/${asset}`, asset);
  const manifest = await downloadText(fetchImpl, `${baseUrl}/SHA256SUMS`, "SHA256SUMS");
  const expected = checksumForAsset(manifest, asset);
  if (!expected) throw new Error(`${asset} is missing from SHA256SUMS`);
  const actual = await sha256(binaryBytes);
  if (actual !== expected) throw new Error(`SHA256 mismatch for ${asset}`);

  const tempPath = `${executablePath}.${process.pid}.download`;
  try {
    writeFileSync(tempPath, binaryBytes, { flag: "wx", mode: 0o755 });
    try {
      chmodSync(tempPath, 0o755);
    } catch {
      /* best effort on Windows */
    }
    renameSync(tempPath, executablePath);
  } catch (err) {
    try {
      unlinkSync(tempPath);
    } catch {
      /* best effort cleanup */
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`could not replace ${basename(executablePath)} safely (${detail})`);
  }
  console.log(`upgraded usage-tracker to v${version}`);
}

function standaloneExecutable(path: string): string {
  const executablePath = resolve(path);
  const name = basename(executablePath).toLowerCase();
  if (name !== BINARY && name !== `${BINARY}.exe`) {
    throw new Error("upgrade is available only from the standalone usage-tracker binary");
  }
  try {
    if (lstatSync(executablePath).isSymbolicLink()) {
      throw new Error("upgrade refuses to replace a symbolic-link executable");
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("symbolic-link")) throw err;
  }
  return executablePath;
}

async function fetchJson(fetchImpl: typeof fetch, url: string, label: string): Promise<any> {
  const response = await fetchResponse(fetchImpl, url, label);
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}

async function download(fetchImpl: typeof fetch, url: string, label: string): Promise<Uint8Array> {
  const response = await fetchResponse(fetchImpl, url, label);
  return new Uint8Array(await response.arrayBuffer());
}

async function downloadText(fetchImpl: typeof fetch, url: string, label: string): Promise<string> {
  const response = await fetchResponse(fetchImpl, url, label);
  return response.text();
}

async function fetchResponse(fetchImpl: typeof fetch, url: string, label: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "usage-tracker",
      },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`could not download ${label} (${detail})`);
  }
  if (!response.ok) throw new Error(`${label} download failed (status ${response.status})`);
  return response;
}

function normalizeVersion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const version = value.replace(/^v/, "");
  return /^\d+\.\d+\.\d+$/.test(version) ? version : null;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
