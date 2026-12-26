import { useRpc, useTranslation, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { openFolderTabRpc } from "../shared/rpc";
import { resolveFolder } from "../shared/paths";
import { messages } from "./messages";
import { VSCodeView } from "./VSCodeView";

/**
 * A folder tab ("Open Folder in Container..."): the folder at `relative` in this tab's
 * workspace, in its dev container. The same tab in another worktree shows that worktree's
 * folder, in its own container.
 */
export function VSCodeFolderPanel({ relative, workspaceId, theme }: PluginWorkspacePanelProps & { relative: string }) {
  const { t } = useTranslation(messages);
  const workspace = useWorkspace(workspaceId, (w) => w.directory);
  const directory = workspace ? resolveFolder(workspace, relative) : null;
  const prepare = useRpc(openFolderTabRpc);
  const [state, setState] = useState<"checking" | "ready" | "missing">("checking");

  useEffect(() => {
    if (!directory) return;
    let cancelled = false;
    setState("checking");
    void prepare({ directory })
      .then((r) => !cancelled && setState(r.devcontainer ? "ready" : "missing"))
      .catch(() => !cancelled && setState("ready"));
    return () => {
      cancelled = true;
    };
  }, [directory, prepare]);

  if (state === "ready") return <VSCodeView directory={directory} workspaceId={workspaceId} theme={theme} />;
  const c = theme.colors;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: c.surface0 }}>
      {state === "missing" ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 12, textAlign: "center" }}>{t("noDevContainer", { folder: relative })}</Text>
      ) : (
        <ActivityIndicator size="small" color={c.foregroundMuted} />
      )}
    </View>
  );
}
