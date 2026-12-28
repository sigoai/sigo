import {
  AgentPresetLaunchSchema,
  CloseDisposition,
  ClosePaneIntentSchema,
  CloseTabIntentSchema,
  CommandLaunchSchema,
  createProto,
  CreateTerminalIntentSchema,
  MovePaneIntentSchema,
  MovePaneTargetSchema,
  MoveTabIntentSchema,
  NewWorktreeSchema,
  OpenFilePaneIntentSchema,
  AgentPreset as ProtoAgentPreset,
  MovePaneZone as ProtoMovePaneZone,
  RenameIntentSchema,
  RenamePaneIntentSchema,
  ReorderSpacesIntentSchema,
  ResizeSplitIntentSchema,
  RestoreClosedIntentSchema,
  ShellLaunchSchema,
  SpacePlacementSchema,
  SplitChildSizeSchema,
  SplitCurrentDirectoryPlacementSchema,
  SplitDirection,
  SplitPaneIntentSchema,
  SplitPlacementSchema,
  TabCurrentDirectoryPlacementSchema,
  TabPlacementSchema,
  TerminalLaunchSchema,
  TerminalPlacementSchema,
  type EditLayoutRequest,
} from "@sigo/daemon-protocol";

import type {
  AgentPreset,
  LayoutIntent,
  MovePaneZone,
  SplitDirection as SplitDirectionName,
} from "../contract.ts";

function encodeSplitDirection(direction: SplitDirectionName): SplitDirection {
  switch (direction) {
    case "right":
      return SplitDirection.RIGHT;
    case "down":
      return SplitDirection.DOWN;
    case "left":
      return SplitDirection.LEFT;
    case "up":
      return SplitDirection.UP;
  }
}

function encodeCloseDisposition(
  disposition: "keep" | "end" | "end-if-idle" | undefined,
): CloseDisposition {
  if (disposition === "end-if-idle") return CloseDisposition.END_IF_IDLE;
  if (disposition === "end") return CloseDisposition.END;
  if (disposition === "keep") return CloseDisposition.KEEP;
  return CloseDisposition.UNSPECIFIED;
}

function encodeMoveZone(zone: MovePaneZone): ProtoMovePaneZone {
  switch (zone) {
    case "left":
      return ProtoMovePaneZone.LEFT;
    case "right":
      return ProtoMovePaneZone.RIGHT;
    case "top":
      return ProtoMovePaneZone.TOP;
    case "bottom":
      return ProtoMovePaneZone.BOTTOM;
    case "center":
      return ProtoMovePaneZone.CENTER;
  }
}

function encodeAgentPreset(preset: AgentPreset): ProtoAgentPreset {
  switch (preset) {
    case "claude":
      return ProtoAgentPreset.CLAUDE;
    case "codex":
      return ProtoAgentPreset.CODEX;
    case "opencode":
      return ProtoAgentPreset.OPENCODE;
    case "antigravity":
      return ProtoAgentPreset.ANTIGRAVITY;
    case "pi":
      return ProtoAgentPreset.PI;
  }
}

/** Encode a validated domain `LayoutIntent` into a Protobuf `EditLayoutRequest["intent"]` oneof. */
export function encodeProtoLayoutIntent(
  intent: LayoutIntent,
): NonNullable<EditLayoutRequest["intent"]> {
  switch (intent.kind) {
    case "create-terminal": {
      const placement = (() => {
        switch (intent.placement.kind) {
          case "space":
            return createProto(TerminalPlacementSchema, {
              kind: {
                case: "space",
                value: createProto(SpacePlacementSchema, {
                  ...(intent.placement.name !== undefined && { name: intent.placement.name }),
                  ...(intent.placement.folder !== undefined && { folder: intent.placement.folder }),
                }),
              },
            });
          case "tab":
            return createProto(TerminalPlacementSchema, {
              kind: {
                case: "tab",
                value: createProto(TabPlacementSchema, { spaceId: intent.placement.spaceId }),
              },
            });
          case "tab-current-directory":
            return createProto(TerminalPlacementSchema, {
              kind: {
                case: "tabCurrentDirectory",
                value: createProto(TabCurrentDirectoryPlacementSchema, {
                  spaceId: intent.placement.spaceId,
                  ...(intent.placement.terminal !== null && {
                    terminal: intent.placement.terminal,
                  }),
                }),
              },
            });
          case "split":
            return createProto(TerminalPlacementSchema, {
              kind: {
                case: "split",
                value: createProto(SplitPlacementSchema, {
                  spaceId: intent.placement.spaceId,
                  tabId: intent.placement.tabId,
                  paneId: intent.placement.paneId,
                  direction: encodeSplitDirection(intent.placement.direction),
                }),
              },
            });
          case "split-current-directory":
            return createProto(TerminalPlacementSchema, {
              kind: {
                case: "splitCurrentDirectory",
                value: createProto(SplitCurrentDirectoryPlacementSchema, {
                  spaceId: intent.placement.spaceId,
                  tabId: intent.placement.tabId,
                  paneId: intent.placement.paneId,
                  direction: encodeSplitDirection(intent.placement.direction),
                  ...(intent.placement.terminal !== null && {
                    terminal: intent.placement.terminal,
                  }),
                }),
              },
            });
        }
      })();

      const run = (() => {
        switch (intent.run.kind) {
          case "shell":
            return createProto(TerminalLaunchSchema, {
              kind: { case: "shell", value: createProto(ShellLaunchSchema, {}) },
            });
          case "command":
            return createProto(TerminalLaunchSchema, {
              kind: {
                case: "command",
                value: createProto(CommandLaunchSchema, { command: intent.run.command }),
              },
            });
          case "agent-preset":
            return createProto(TerminalLaunchSchema, {
              kind: {
                case: "agentPreset",
                value: createProto(AgentPresetLaunchSchema, {
                  preset: encodeAgentPreset(intent.run.preset),
                }),
              },
            });
        }
      })();

      return {
        case: "createTerminal",
        value: createProto(CreateTerminalIntentSchema, {
          id: intent.id,
          placement,
          run,
          ...(intent.worktree !== null && { worktree: intent.worktree }),
          ...(intent.newWorktree !== undefined && {
            newWorktree: createProto(NewWorktreeSchema, intent.newWorktree),
          }),
          ...(intent.name !== undefined && { name: intent.name }),
        }),
      };
    }
    case "split-pane":
      return {
        case: "splitPane",
        value: createProto(SplitPaneIntentSchema, {
          id: intent.id,
          spaceId: intent.spaceId,
          tabId: intent.tabId,
          paneId: intent.paneId,
          terminal: intent.terminal,
          direction: encodeSplitDirection(intent.direction),
        }),
      };
    case "open-file-pane":
      return {
        case: "openFilePane",
        value: createProto(OpenFilePaneIntentSchema, {
          id: intent.id,
          spaceId: intent.spaceId,
          tabId: intent.tabId,
          paneId: intent.paneId,
          path: intent.path,
          direction: encodeSplitDirection(intent.direction),
        }),
      };
    case "close-pane":
      return {
        case: "closePane",
        value: createProto(ClosePaneIntentSchema, {
          spaceId: intent.spaceId,
          tabId: intent.tabId,
          paneId: intent.paneId,
          disposition: encodeCloseDisposition(intent.disposition),
        }),
      };
    case "close-tab":
      return {
        case: "closeTab",
        value: createProto(CloseTabIntentSchema, {
          spaceId: intent.spaceId,
          tabId: intent.tabId,
          disposition: encodeCloseDisposition(intent.disposition),
        }),
      };
    case "rename":
      return {
        case: "rename",
        value: createProto(RenameIntentSchema, {
          spaceId: intent.spaceId,
          ...(intent.tabId !== undefined && { tabId: intent.tabId }),
          name: intent.name,
        }),
      };
    case "rename-pane":
      return {
        case: "renamePane",
        value: createProto(RenamePaneIntentSchema, {
          spaceId: intent.spaceId,
          tabId: intent.tabId,
          paneId: intent.paneId,
          name: intent.name,
        }),
      };
    case "move-tab":
      return {
        case: "moveTab",
        value: createProto(MoveTabIntentSchema, {
          spaceId: intent.spaceId,
          tabId: intent.tabId,
          index: intent.index,
        }),
      };
    case "resize-split":
      return {
        case: "resizeSplit",
        value: createProto(ResizeSplitIntentSchema, {
          spaceId: intent.spaceId,
          tabId: intent.tabId,
          splitId: intent.splitId,
          sizes: intent.sizes.map((item) =>
            createProto(SplitChildSizeSchema, { id: item.id, weight: item.weight }),
          ),
        }),
      };
    case "reorder-spaces":
      return {
        case: "reorderSpaces",
        value: createProto(ReorderSpacesIntentSchema, {
          order: [...intent.order],
        }),
      };
    case "restore-closed":
      return {
        case: "restoreClosed",
        value: createProto(RestoreClosedIntentSchema, {
          id: intent.id,
          closedSpaceJson: JSON.stringify(intent.closedSpace),
          ...(intent.paneId !== undefined && { paneId: intent.paneId }),
          spaceIndex: intent.spaceIndex,
          tabIndex: intent.tabIndex,
          sharedTerminals: [...intent.sharedTerminals],
        }),
      };
    case "move-pane":
      return {
        case: "movePane",
        value: createProto(MovePaneIntentSchema, {
          ...(intent.id !== undefined && { id: intent.id }),
          spaceId: intent.spaceId,
          tabId: intent.tabId,
          paneId: intent.paneId,
          target: createProto(MovePaneTargetSchema, {
            paneId: intent.target.paneId,
            zone: encodeMoveZone(intent.target.zone),
          }),
        }),
      };
  }
}
