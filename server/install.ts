import { execCommand } from "@getpaseo/plugin/server";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// Pinned so every install runs the same VS Code. Bump deliberately.
// code-server 4.150.0 is VS Code 1.150.0.
export const CODE_SERVER_VERSION = "4.150.0";
const SHA256: Record<string, string> = {
  "windows-amd64": "dc56d4d0d4d6cff4af4e838b6f16401ac75c363328ffc87a374f84505e2fb6c4",
  "linux-amd64": "d3f85e164e984c41c763fe15583a3c12644849fa353f10a04c48e96a5a4ff210",
  "linux-arm64": "be3c30e6e4269081324c52347035f1cb50a9f2f7ff22ede7fe5a20a9a8894b59",
  "macos-amd64": "ffd5e99fd5a053b371c9307b1b93de45bfade8bc23d838400c6748af79a5f598",
  "macos-arm64": "5c2c2183b4d4f4e797d8335c5a3b530c1a0e7115aefaa8c8898240249ea792ac",
};

/** Where code-server, its data and its extensions live, outside the plugin checkout. */
export const DATA_DIR = path.join(process.env.PASEO_HOME || path.join(os.homedir(), ".paseo"), "plugin-data", "paseo-vscode");
export const SERVER_DIR = path.join(DATA_DIR, "code-server");
export const SERVER_NODE = path.join(SERVER_DIR, "lib", process.platform === "win32" ? "node.exe" : "node");
// Run the same command as bin/code-server.cmd directly, without cmd.exe interpreting paths.
export const SERVER_BIN = process.platform === "win32" ? SERVER_NODE : path.join(SERVER_DIR, "bin", "code-server");
export const SERVER_ARGS = process.platform === "win32" ? [SERVER_DIR] : [];
/** VS Code's built-in extensions inside code-server (where Paseo Bridge is installed). */
export const BUILTIN_EXTENSIONS_DIR = path.join(SERVER_DIR, "lib", "vscode", "extensions");
const VERSION_FILE = path.join(SERVER_DIR, ".paseo-version");

export function release(platform: NodeJS.Platform = process.platform, architecture: string = process.arch) {
  const system = { linux: "linux", darwin: "macos", win32: "windows" }[platform as string];
  const arch = { x64: "amd64", arm64: "arm64" }[architecture];
  const target = `${system}-${arch}`;
  if (!SHA256[target]) {
    throw new Error(`No code-server build for ${platform}-${architecture}. Use Windows x64, or Linux or macOS on x64 or arm64.`);
  }
  return { name: `code-server-${CODE_SERVER_VERSION}-${target}`, sha256: SHA256[target] };
}

function hasServerFiles(dir: string) {
  return [SERVER_BIN, SERVER_NODE, path.join(SERVER_DIR, "out", "node", "entry.js")]
    .every((file) => existsSync(path.join(dir, path.relative(SERVER_DIR, file))));
}

export async function isInstalled(): Promise<boolean> {
  if (!hasServerFiles(SERVER_DIR)) return false;
  try {
    return (await readFile(VERSION_FILE, "utf8")).trim() === CODE_SERVER_VERSION;
  } catch {
    return false;
  }
}

async function download({ name, sha256 }: ReturnType<typeof release>, onProgress: (fraction: number) => void): Promise<string> {
  const url = `https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/${name}.tar.gz`;
  await mkdir(DATA_DIR, { recursive: true });
  const archive = path.join(DATA_DIR, `${name}.tar.gz.part`);

  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}) from ${url}`);
  const total = Number(response.headers.get("content-length")) || 0;
  let received = 0;
  const body = Readable.fromWeb(response.body as any);
  const hash = createHash("sha256");
  body.on("data", (chunk: Buffer) => {
    hash.update(chunk);
    received += chunk.length;
    if (total) onProgress(Math.min(received / total, 0.99));
  });
  await pipeline(body, createWriteStream(archive));
  if (hash.digest("hex") !== sha256) {
    await rm(archive, { force: true });
    throw new Error(`The ${name} download does not match the published SHA-256.`);
  }
  return archive;
}

// Keep the Linux archive intact on Windows. Extract it inside the container so Linux
// executable permissions and symlinks survive.
const containerRelease = release("linux", "x64");
export const CONTAINER_ARCHIVE = path.join(DATA_DIR, `${containerRelease.name}.tar.gz`);
let containerDownload: Promise<void> | undefined;
export async function ensureContainerArchive(onProgress: (fraction: number) => void) {
  if (existsSync(CONTAINER_ARCHIVE)) return;
  containerDownload ??= download(containerRelease, onProgress)
    .then((file) => rename(file, CONTAINER_ARCHIVE))
    .finally(() => { containerDownload = undefined; });
  await containerDownload;
}

/** Downloads and unpacks code-server. Reports progress from 0 to 1. */
export async function install(onProgress: (fraction: number) => void): Promise<void> {
  const archive = await download(release(), onProgress);
  const staging = path.join(DATA_DIR, "code-server.staging");

  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  try {
    await execCommand("tar", ["xzf", archive, "-C", staging, "--strip-components=1"]);
  } catch (error) {
    throw new Error(`Could not unpack code-server: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!hasServerFiles(staging)) throw new Error("The code-server archive has an unexpected layout.");
  await writeFile(path.join(staging, ".paseo-version"), `${CODE_SERVER_VERSION}\n`);

  await rm(SERVER_DIR, { recursive: true, force: true });
  await rename(staging, SERVER_DIR);
  await rm(archive, { force: true });
  onProgress(1);
}
