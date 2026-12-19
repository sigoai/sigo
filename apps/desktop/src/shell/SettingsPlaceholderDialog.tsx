import { type Accessor, Text, View } from "nsh";
import type {
  AccountSnapshot,
  ComputerSnapshot,
  ComputersSnapshot,
  ShellSnapshot,
  UpdaterSnapshot,
} from "sigo-native";

import { AccountPanel } from "../account/index.ts";
import { ComputerServiceCard } from "../computer/index.ts";
import { ComputersPanel } from "../computers/index.ts";
import { TerminalSettingsControls } from "../terminal/index.ts";
import { Dialog, IconButton, Scroll } from "../ui/index.ts";
import { UpdatePrompts } from "../updater/UpdatePrompts.tsx";

export interface SettingsPlaceholderDialogProps {
  readonly open: Accessor<boolean>;
  readonly onOpenChange: (open: boolean) => void;
  readonly theme: Accessor<"dark" | "light">;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
}

/**
 * Temporary native Settings `Dialog` placeholder (SIGO-1104).
 *
 * Hosts Account, This computer, Computers, Terminal font, and Updates panels rescued from the
 * removed `!hasWorkbench()` fallback stack. Never creates or touches `sigo.webview` (Decision
 * 0158). Replaced by the full 960x680 10-section native Settings dialog in `SIGO-1119` and
 * `SIGO-1120`.
 */
export function SettingsPlaceholderDialog(props: SettingsPlaceholderDialogProps) {
  return (
    <Dialog
      open={props.open()}
      onOpenChange={(event) => props.onOpenChange(event.open)}
      size="settings"
      accessibilityLabel="Settings"
      testID="desk-settings-dialog"
      class="p-0 overflow-hidden"
    >
      <View class="flex-1 flex-col bg-surface-ground">
        <View class="h-[44px] px-4 flex-row items-center justify-between border-b border-line-hair shrink-0">
          <Text
            testID="desk-settings-dialog-title"
            class="text-(--text-body) font-semibold text-fg select-none"
          >
            Settings
          </Text>
          <IconButton
            testID="desk-settings-dialog-close"
            icon="x"
            size="sm"
            variant="ghost"
            accessibilityLabel="Close Settings"
            onPress={() => props.onOpenChange(false)}
          />
        </View>
        <Scroll testID="desk-settings-dialog-scroll" class="flex-1 p-4">
          <View class="flex-col gap-4 pb-6">
            {props.account ? <AccountPanel account={props.account} theme={props.theme} /> : null}
            {props.computerSnapshot ? (
              <ComputerServiceCard snapshot={props.computerSnapshot} theme={props.theme} />
            ) : null}
            {props.computers ? (
              <ComputersPanel computers={props.computers} theme={props.theme} />
            ) : null}
            <TerminalSettingsControls snapshot={props.snapshot} theme={props.theme} />
            {props.updaterSnapshot ? (
              <UpdatePrompts
                snapshot={props.updaterSnapshot}
                theme={props.theme}
                showSettings={() => true}
              />
            ) : null}
          </View>
        </Scroll>
      </View>
    </Dialog>
  );
}
