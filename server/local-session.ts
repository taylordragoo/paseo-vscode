import { execCommand, spawnProcess } from "@getpaseo/plugin/server";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BRIDGE_PATH, hostPath } from "./bridge";
import { installBridgeExtension } from "./bridge-extension";
import { assertApproved } from "./downloads";
import { CONFIG_FILE, ensureExtensions, EXTENSIONS_DIR, SERVER_DATA_DIR } from "./extensions";
import { BUILTIN_EXTENSIONS_DIR, DATA_DIR, install, isInstalled, SERVER_ARGS, SERVER_BIN, SERVER_DIR } from "./install";
import { loadNetwork, loopbackHost } from "./network";
import { killGroup, stopGroup, stopTree, waitForListening, windowsPipe } from "./processes";
import { startProxy, type Proxy } from "./proxy";
import { Session } from "./session";
import { installThemeExtension, updateTheme } from "./theme-extension";

const PID_FILE = path.join(DATA_DIR, "server.pid");

/** A server left behind by a daemon that crashed before cleaning up. */
async function stopStaleServer() {
  let pgid: number;
  try {
    pgid = Number((await readFile(PID_FILE, "utf8")).trim());
  } catch {
    return;
  }
  if (Number.isInteger(pgid) && pgid > 1) {
    // Only if that group is still ours: its leader runs our VS Code build.
    if (process.platform === "win32") {
      // A recycled PID could belong to an unrelated app or the dev container CLI.
      const check = `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pgid}"; if ($p.ExecutablePath -eq $env:PASEO_SERVER_BIN -and $p.CommandLine.Contains('--socket ')) { taskkill.exe /PID ${pgid} /T /F }`;
      await execCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", check], {
        env: { ...process.env, PASEO_SERVER_BIN: SERVER_BIN }, timeout: 10000,
      }).catch(() => {});
    } else {
      const cmdline = await readFile(`/proc/${pgid}/cmdline`, "utf8").catch(() => "");
      if (cmdline.includes(SERVER_DIR)) await stopGroup(pgid);
    }
  }
  await rm(PID_FILE, { force: true });
}

/** The folder's only `*.code-workspace` file, if it has exactly one. */
export function findWorkspaceFile(directory: string): string | null {
  let names: string[];
  try {
    names = readdirSync(directory).filter((name) => name.endsWith(".code-workspace"));
  } catch {
    return null;
  }
  return names.length === 1 ? path.join(directory, names[0]) : null;
}

// The local window and its dev container can start at the same time.
let installing: Promise<void> | undefined;
export async function ensureCodeServer(onProgress: (fraction: number) => void) {
  if (!(await isInstalled())) {
    assertApproved("code-server");
    installing ??= install(onProgress).finally(() => { installing = undefined; });
    await installing;
  }
  await installBridgeExtension(BUILTIN_EXTENSIONS_DIR);
  await installThemeExtension(BUILTIN_EXTENSIONS_DIR);
}

// The web workbench reads URI paths. The extension host still needs native fsPath values.
export function workbenchPath(file: string, platform: NodeJS.Platform = process.platform) {
  if (platform !== "win32") return file;
  return path.win32.normalize(file).replaceAll("\\", "/").replace(/^([A-Za-z]:)/, "/$1");
}

async function localSocket() {
  if (process.platform === "win32") return windowsPipe();
  const runtimeDir = process.env.XDG_RUNTIME_DIR && process.env.XDG_RUNTIME_DIR.length < 60 ? process.env.XDG_RUNTIME_DIR : DATA_DIR;
  const socketPath = path.join(runtimeDir, `paseo-vscode-${process.getuid?.() ?? os.userInfo().uid}.sock`);
  await rm(socketPath, { force: true });
  return socketPath;
}

/** One local code-server for every workspace opened outside a dev container. */
export class LocalSession extends Session {
  private child: ChildProcessWithoutNullStreams | null = null;
  private proxy: Proxy | null = null;

  constructor(private readonly extensions: () => Promise<readonly string[]>) {
    super();
  }

  protected hostDirectory(folder: string) {
    return hostPath(folder);
  }

  protected vscodeFolder(directory: string) {
    return directory;
  }

  protected vscodePath(file: string) {
    return file;
  }

  /**
   * A folder holding exactly one `.code-workspace` file opens that workspace (multi-root:
   * front, back, infra...), like `code my.code-workspace`; otherwise the folder itself.
   */
  protected windowQuery(directory: string) {
    const file = findWorkspaceFile(directory);
    return `${file ? "workspace" : "folder"}=${encodeURIComponent(workbenchPath(file ?? directory))}`;
  }

  /** Installs configured extensions that are missing (setting changed while running). */
  async syncExtensions() {
    const failures = await ensureExtensions(await this.extensions());
    for (const f of failures) console.warn(`[paseo-vscode] Could not install ${f}`);
  }

  protected async boot(cancelled: () => boolean) {
    await ensureCodeServer((progress) => this.setProgress("installing", progress));
    if (cancelled()) return;
    this.setProgress("starting");

    const secret = randomBytes(24).toString("hex");
    await mkdir(SERVER_DATA_DIR, { recursive: true });
    await mkdir(EXTENSIONS_DIR, { recursive: true });
    // Before VS Code starts, so they load in its first window.
    await this.syncExtensions();
    await stopStaleServer();

    if (cancelled()) return;
    const socketPath = await localSocket();

    const portFile = path.join(DATA_DIR, "proxy-port");
    const { port: fixedPort } = await loadNetwork();
    const preferredPort = fixedPort || Number((await readFile(portFile, "utf8").catch(() => "")).trim()) || undefined;
    const proxy = await startProxy({
      preferredPort,
      strictPort: !!fixedPort,
      secret,
      upstreamSocket: () => this.isReady() ? socketPath : null,
      bridge: this.bridge,
      onAppearance: (appearance) => updateTheme(BUILTIN_EXTENSIONS_DIR, appearance),
    });
    if (cancelled()) return proxy.close();
    this.proxy = proxy;
    try {
      if (proxy.port !== preferredPort) await writeFile(portFile, `${proxy.port}\n`);
      if (cancelled()) return;
      await this.launch(proxy, socketPath, cancelled);
    } catch (error) {
      if (this.proxy === proxy) await this.teardown();
      throw error;
    }
  }

  private async launch(proxy: Proxy, socketPath: string, cancelled: () => boolean) {
    const child = spawnProcess(
      SERVER_BIN,
      [
        ...SERVER_ARGS,
        // Its own config file (written by ensureExtensions), so code-server never touches
        // ~/.config/code-server/config.yaml.
        "--config", CONFIG_FILE,
        "--socket", socketPath,
        ...(process.platform === "win32" ? [] : ["--socket-mode", "600"]),
        "--auth", "none",
        "--user-data-dir", SERVER_DATA_DIR,
        "--extensions-dir", EXTENSIONS_DIR,
        "--disable-telemetry",
        "--disable-update-check",
        "--disable-workspace-trust",
        "--disable-getting-started-override",
      ],
      {
        stdio: "pipe",
        detached: process.platform !== "win32",
        env: {
          ...process.env,
          // Read by the Paseo Bridge extension in each window's extension host.
          PASEO_BRIDGE_URL: `http://${loopbackHost()}:${proxy.port}${BRIDGE_PATH}`,
          PASEO_BRIDGE_TOKEN: this.bridge.token,
          PASEO_MODE: "local",
        },
      },
    );
    this.child = child;
    await Promise.all([waitForListening(child), child.pid && writeFile(PID_FILE, `${child.pid}\n`)]);
    if (cancelled()) return; // teardown() stops the child it now owns
    this.setReady(proxy.baseUrl);

    child.once("exit", () => {
      if (this.child !== child) return;
      this.child = null;
      if (process.platform !== "win32" && child.pid) killGroup(child.pid, "SIGTERM");
      this.proxy?.close();
      this.proxy = null;
      this.crashed();
    });
  }

  protected async teardown() {
    this.proxy?.close();
    this.proxy = null;
    const child = this.child;
    this.child = null;
    if (child?.pid) {
      await stopTree(child);
      await rm(PID_FILE, { force: true });
      console.log("[paseo-vscode] VS Code stopped.");
    }
  }
}
