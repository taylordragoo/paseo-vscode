const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, after } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "Paseo test "));
process.env.PASEO_HOME = home;
process.env.LOCALAPPDATA = home;
process.env.USERPROFILE = home;
after(() => fs.promises.rm(home, { recursive: true, force: true, maxRetries: 5 }));

const { release, CODE_SERVER_VERSION, DATA_DIR, isInstalled, install } = require("../node_modules/.test/server/install");
const { workbenchPath } = require("../node_modules/.test/server/local-session");
const { windowsPipe } = require("../node_modules/.test/server/processes");
const { resolveFolder } = require("../node_modules/.test/shared/paths");

test("only published code-server platforms are selected", () => {
  const prefix = "code-server-" + CODE_SERVER_VERSION;
  assert.equal(release("win32", "x64").name, prefix + "-windows-amd64");
  assert.equal(release("linux", "x64").name, prefix + "-linux-amd64");
  assert.equal(release("darwin", "arm64").name, prefix + "-macos-arm64");
  assert.throws(() => release("win32", "arm64"), /Windows x64/);
  assert.throws(() => release("win32", "ia32"), /Windows x64/);
});

test("a corrupt archive cannot become an installation", async (t) => {
  t.mock.method(global, "fetch", async () => new Response("broken archive"));
  await assert.rejects(install(() => {}), /SHA-256/);
  assert.equal(await isInstalled(), false);
});

test("workbench URI paths and native folder tabs use the daemon's path style", () => {
  assert.equal(workbenchPath("C:\\My Repo\\x#1.code-workspace", "win32"), "/C:/My Repo/x#1.code-workspace");
  assert.equal(workbenchPath("/home/foo\\bar", "linux"), "/home/foo\\bar");
  assert.equal(resolveFolder("C:\\work\\app", "..\\api"), "C:\\work\\api");
  assert.equal(resolveFolder("C:\\", "../api"), "C:\\api");
  assert.equal(resolveFolder("\\\\host\\share\\repo", "../../api"), "\\\\host\\share\\api");
  assert.equal(resolveFolder("/home/me/repo", "../api"), "/home/me/api");
});

test("named pipes are unique and independent of the workspace", () => {
  assert.ok(windowsPipe().startsWith("\\\\.\\pipe\\paseo-vscode-"));
  assert.notEqual(windowsPipe(), windowsPipe());
});

// Opt in with a local copy of the pinned Windows tarball. No network download.
const archive = process.env.PASEO_TEST_WINDOWS_ARCHIVE;
test("Windows first launch, workbench, workspace and shutdown", {
  skip: process.platform !== "win32" || !archive,
}, async (t) => {
  const { VSCodeHost } = require("../node_modules/.test/server/vscode");
  const { approve, missingDownloads } = require("../node_modules/.test/server/downloads");
  const host = new VSCodeHost();
  const folder = path.join(home, "Folder #1");
  fs.mkdirSync(folder);
  const request = global.fetch;
  const download = t.mock.method(global, "fetch", async (url) => {
    assert.ok(url.endsWith("/" + release().name + ".tar.gz"));
    return new Response(fs.createReadStream(archive));
  });
  try {
    assert.deepEqual((await host.open(folder)).downloads, ["code-server"]);
    assert.equal(download.mock.callCount(), 0);
    approve(["code-server"]);
    let result;
    for (let i = 0; i < 600; i++) {
      result = await host.open(folder);
      if (result.status === "ready" || result.status === "error") break;
      await delay(200);
    }
    assert.equal(result.status, "ready", result.message);
    assert.equal(download.mock.callCount(), 1);
    assert.equal(await isInstalled(), true);
    assert.deepEqual(await missingDownloads(true), ["container-code-server", "devcontainer-cli"]);
    const url = new URL(result.url);
    assert.equal(url.searchParams.get("folder"), workbenchPath(folder));
    assert.equal((await request(url.origin)).status, 404);
    const page = await request(url);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /vscode-workbench-web-configuration/);
    assert.match(html, /__paseo\/ready.js/);
    assert.match(html, /configurationDefaults/);
    // The workbench opens a WebSocket through the same proxy and named pipe.
    const ws = new WebSocket("ws://" + url.host + url.pathname);
    try {
      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = () => reject(new Error("WebSocket upgrade failed"));
        AbortSignal.timeout(10000).onabort = () => reject(new Error("WebSocket upgrade timed out"));
      });
    } finally {
      ws.close();
    }
    const workspace = path.join(folder, "My Project.code-workspace");
    fs.writeFileSync(workspace, '{"folders":[{"path":"."}]}');
    const next = await host.open(folder);
    assert.equal(new URL(next.url).searchParams.get("workspace"), workbenchPath(workspace));
  } finally {
    await host.stop();
  }
  assert.equal(fs.existsSync(path.join(DATA_DIR, "server.pid")), false);
});
