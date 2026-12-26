// Compile against the NSH-generated declarations, including the discriminants and payloads.
import type {
  AccountStatus,
  ApprovalDecision,
  ChatWorkState,
  ComputerStatus,
  CorePhase,
  FilePeekKind,
  InboxMark,
  LayoutCommand,
  PaletteKind,
  ShellCommand,
} from "sigo-native";

type Reject<T extends false> = T;
type Accept<T extends true> = T;

export type LayoutContract = [
  Accept<{ type: "createSplit"; direction: "right" } extends LayoutCommand ? true : false>,
  Reject<{ type: "createSplit"; direction: "diagonal" } extends LayoutCommand ? true : false>,
  Reject<{ type: "focusPane" } extends LayoutCommand ? true : false>,
  Reject<"serialized intent" extends LayoutCommand ? true : false>,
];

export type ShellContract = [
  Accept<{ type: "setTerminalColorScheme"; scheme: "paper" } extends ShellCommand ? true : false>,
  Reject<{ type: "setTerminalColorScheme"; scheme: "unknown" } extends ShellCommand ? true : false>,
  Reject<{ type: "setPaneVisibility"; paneId: string } extends ShellCommand ? true : false>,
  Reject<"serialized intent" extends ShellCommand ? true : false>,
];

export type SnapshotContract = [
  Reject<"connected" extends AccountStatus ? true : false>,
  Reject<"signedIn" extends CorePhase ? true : false>,
  Reject<"working" extends ChatWorkState ? true : false>,
  Reject<"connected" extends ComputerStatus ? true : false>,
  Reject<"document" extends FilePeekKind ? true : false>,
  Reject<"folder" extends PaletteKind ? true : false>,
  Reject<"dismiss" extends InboxMark ? true : false>,
  Reject<"cancel" extends ApprovalDecision ? true : false>,
];
