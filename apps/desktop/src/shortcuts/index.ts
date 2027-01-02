export { buildApplicationMenuTree } from "./application-menu.ts";
export {
  DesktopShortcutsBootstrap,
  runDesktopCommand,
  type DesktopShortcutsBootstrapProps,
} from "./DesktopShortcutsBootstrap.tsx";
export {
  handleTargetedCommand,
  registerComponentCommand,
  requestTargetedCommand,
  runComponentCommand,
  type ComponentCommandHandler,
  type ComponentCommandId,
  type TargetedCommandId,
} from "./command-handlers.ts";
export {
  desktopCommandTitle,
  desktopCommandUnavailableReason,
  type DesktopCommandContext,
  NEW_TERMINAL_DIALOG_COMMAND_TITLE,
  routeTerminalCreationCommand,
  type TerminalCreationRoute,
} from "./desktop-command-routing.ts";
export { KeyboardPageMenu } from "./KeyboardPageMenu.tsx";
export { KeyboardSettingsView, type KeyboardSettingsViewProps } from "./KeyboardSettingsView.tsx";
export {
  buildDesktopMenuItems,
  buildNshKeymapSpecs,
  buildTerminalEditBindings,
  buildTerminalPassKeystrokes,
  DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
  isEditorProtectedKeystroke,
  isMacosReservedKeystroke,
  MACOS_DESKTOP_ENVIRONMENT,
  nshWhenForBinding,
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
  shortcutTriggerToNshKeystroke,
  toRegisteredBindingVm,
  type DesktopMenuContext,
  type NshKeymapSpec,
} from "./nsh-keymap.ts";
export { NO_RIGHT_PANEL, rightPanelInFront, type RightPanelInFront } from "./right-panel.ts";
export { useRightPanelCommands } from "./right-panel-commands.ts";
export { taskListInFront } from "./task-list-in-front.ts";
export { createTabKeys, tabKeyAt, type TabKeys } from "./tab-keys.ts";
export {
  evaluateShortcutDiagnostic,
  previewKeyboardBackupImport,
  type BackupImportPreview,
  type DiagnosticEvaluation,
  type DiagnosticPreviewContext,
} from "./shortcut-diagnostics.ts";
