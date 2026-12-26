import type { PluginServerContext } from "@getpaseo/plugin/server";
import { VSCodeHost } from "./server/vscode";
import { approveDownloadsRpc, folderTabsRpc, leaseRpc, openFolderTabRpc, openFileRpc, openRpc, rebuildRpc, setModeRpc, targetRpc } from "./shared/rpc";
import { settings } from "./shared/settings";
import { approve } from "./server/downloads";
import { setNetworkLoader } from "./server/network";
import { hostPath } from "./server/bridge";

export default function contribute(server: PluginServerContext) {
  const config = server.registerSettings(settings);
  const extensions = async () => {
    const state = await config.read();
    return state.status === "ready" ? state.values.extensions : [];
  };
  setNetworkLoader(async () => {
    const state = await config.read();
    if (state.status !== "ready") return {};
    const { listenHost, port, publicUrl } = state.values;
    return { listenHost, port, publicUrl };
  });
  const host = new VSCodeHost(extensions);
  // Extensions added in the settings are installed right away (VS Code shows them once its
  // window reloads); removing one does not uninstall it.
  const unsubscribe = config.subscribe(() => void host.syncExtensions());
  server.handle(openRpc, ({ directory }) => host.open(hostPath(directory)));
  server.handle(approveDownloadsRpc, ({ downloads }) => (approve(downloads), { ok: true }));
  server.handle(setModeRpc, async ({ directory, mode }) => (await host.setMode(hostPath(directory), mode), { ok: true }));
  server.handle(rebuildRpc, async ({ directory }) => (await host.rebuild(hostPath(directory)), { ok: true }));
  server.handle(leaseRpc, ({ directory, client, active }) => (host.lease(hostPath(directory), client, active), { ok: true }));
  server.handle(folderTabsRpc, () => ({ folders: host.listFolderTabs() }));
  server.handle(openFolderTabRpc, async ({ directory }) => {
    const folder = hostPath(directory);
    await host.openFolderTab(folder);
    return { devcontainer: host.workspaceInfo(folder).devcontainer };
  });
  server.handle(targetRpc, ({ directory, path }) => ({ directory: host.targetFor(hostPath(directory), path) }));
  server.handle(openFileRpc, ({ directory, path, lineStart, lineEnd }) => host.openFile(hostPath(directory), hostPath(path), lineStart, lineEnd));
  return () => {
    unsubscribe();
    void host.stop();
  };
}
