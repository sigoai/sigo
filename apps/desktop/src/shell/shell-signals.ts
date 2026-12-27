import type { Accessor } from "nsh";
import type { ShellSnapshot } from "sigo-native";

export interface ShellSignals {
  readonly window: Accessor<ShellSnapshot["window"]>;
  readonly connection: Accessor<ShellSnapshot["connection"]>;
  readonly terminal: Accessor<ShellSnapshot["terminal"]>;
  readonly panes: Accessor<ShellSnapshot["panes"]>;
}
