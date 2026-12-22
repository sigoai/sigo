export {
  DesktopShortcutsBootstrap,
  runDesktopCommand,
  type DesktopShortcutsBootstrapProps,
} from "./DesktopShortcutsBootstrap.tsx";
export {
  desktopCommandTitle,
  NEW_TERMINAL_DIALOG_COMMAND_TITLE,
  routeTerminalCreationCommand,
  type TerminalCreationRoute,
} from "./desktop-command-routing.ts";
export { KeyboardPageMenu } from "./KeyboardPageMenu.tsx";
export { KeyboardSettingsView, type KeyboardSettingsViewProps } from "./KeyboardSettingsView.tsx";
export {
  buildDesktopMenuItems,
  buildNshKeymapSpecs,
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
export {
  evaluateShortcutDiagnostic,
  previewKeyboardBackupImport,
  type BackupImportPreview,
  type DiagnosticEvaluation,
  type DiagnosticPreviewContext,
} from "./shortcut-diagnostics.ts";
