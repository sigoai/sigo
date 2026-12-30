import type { InitialTileTone } from "@sigo/design-tokens";
import type { WorkspaceColor } from "@sigo/workspaces/contract";
import { StyleSheet } from "react-native";

/** Layout values for the Inbox Workspace cards and notification rows. */
export const workspaceInboxStyles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginBottom: 10,
    padding: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
  },
  actionPill: {
    flex: 1,
    height: 36,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  rolePill: {
    height: 36,
    borderRadius: 999,
    borderWidth: 1,
    paddingLeft: 14,
    paddingRight: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  errorWrap: {
    marginTop: 10,
  },
  doneGroup: {
    marginHorizontal: 16,
    marginBottom: 10,
    borderRadius: 20,
    overflow: "hidden",
  },
  doneRow: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});

export function workspaceColorToTileTone(color: WorkspaceColor): InitialTileTone {
  switch (color) {
    case "tile-1":
      return 1;
    case "tile-2":
      return 2;
    case "tile-3":
      return 3;
    case "tile-4":
      return 4;
  }
}
