import { type Accessor, cleanup, computed, effect, signal, Text, View, type ViewRef } from "nsh";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import {
  Dialog,
  DialogBody,
  SettingsMenuButton,
  SettingsRow,
  SettingsSection,
} from "../ui/index.ts";
import { parseDesktopKeyboardPreferences, resolveDesktopBindings } from "./nsh-keymap.ts";
import {
  type DiagnosticPreviewContext,
  evaluateShortcutDiagnostic,
} from "./shortcut-diagnostics.ts";
import { keyEventToShortcutPress } from "./ShortcutBindingEditor.tsx";

const CONTEXTS: Readonly<Record<DiagnosticPreviewContext, string>> = {
  "terminal-input": "Typing in a terminal",
  "terminal-output": "Reading a terminal",
  workbench: "Anywhere else",
};
const CONTEXT_IDS = ["terminal-input", "terminal-output", "workbench"] as const;

/**
 * Says who gets a key press (`SIGO-244-shortcut-diagnostic.md`). Nothing runs and nothing is saved.
 * The result clears when the test area loses focus.
 */
export function ShortcutTestDialog(props: {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly onClose: () => void;
}) {
  const context = signal<DiagnosticPreviewContext>("terminal-input");
  const effective = computed(() =>
    resolveDesktopBindings(parseDesktopKeyboardPreferences(props.shortcuts().preferencesJson)),
  );

  function sync(
    focused: boolean,
    result?: NonNullable<ReturnType<typeof evaluateShortcutDiagnostic>>,
    open = true,
  ) {
    void SigoShortcuts.syncDiagnosticState(
      JSON.stringify({
        open,
        focused,
        context: context(),
        lastChord: result?.chord ?? "",
        lastOwner: result?.owner ?? "",
        lastAction: result?.actionTitle ?? "",
        lastExecutable: result?.executable ?? false,
      }),
    );
  }

  const area = signal<ViewRef | null>(null);
  effect(() => area()?.focus());
  sync(true);
  cleanup(() => sync(false, undefined, false));

  function resultText(): string {
    const snap = props.shortcuts();
    if (!snap.diagnosticLastChord) return "If nothing shows, macOS or another app took the keys";
    if (snap.diagnosticLastOwner === "host") return "macOS or Sigo itself uses it";
    if (snap.diagnosticLastOwner === "terminal") return "Goes to the terminal";
    return snap.diagnosticLastExecutable
      ? snap.diagnosticLastAction
      : `${snap.diagnosticLastAction}, but not here`;
  }

  return (
    <Dialog
      open
      size="question"
      closeOnEscape={false}
      accessibilityLabel="Test a shortcut"
      testID="shortcut-test-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <DialogBody
        title="Test a shortcut"
        description="See who gets the keys. Nothing runs and nothing is saved."
        close={{ onPress: () => props.onClose() }}
      >
        <View
          testID="shortcut-diagnostic-area"
          role="button"
          focusable
          ref={(view) => area.set(view)}
          accessibilityLabel="Press the keys to test"
          class="h-[52px] items-center justify-center rounded-(--radius-card) corner-squircle bg-fill-regular cursor-default focus:outline-2 focus:outline-line-focus"
          onFocus={() => sync(true)}
          onBlur={() => sync(false)}
          onKeyDown={(event) => {
            if (event.key === "Tab" && !event.modifiers.control && !event.modifiers.platform)
              return;
            const result = evaluateShortcutDiagnostic(
              keyEventToShortcutPress(event),
              context(),
              effective(),
            );
            if (result) sync(true, result);
          }}
        >
          <Text class="text-(--text-body) text-fg select-none">
            {() => props.shortcuts().diagnosticLastChord || "Press the keys…"}
          </Text>
        </View>
        <Text
          testID="shortcut-diagnostic-result"
          role="status"
          class="text-(--text-body) text-fg-muted"
        >
          {() => resultText()}
        </Text>
        <SettingsSection>
          <SettingsRow title="While">
            <SettingsMenuButton
              testID="shortcut-diagnostic-context"
              label={CONTEXTS[context()]}
              accessibilityLabel={`While, ${CONTEXTS[context()]}`}
              menuId="shortcut-diagnostic-context"
              items={() =>
                CONTEXT_IDS.map((id) => ({
                  id,
                  label: CONTEXTS[id],
                  checked: context() === id,
                  onSelect: () => {
                    context.set(id);
                    sync(true);
                  },
                }))
              }
            />
          </SettingsRow>
        </SettingsSection>
      </DialogBody>
    </Dialog>
  );
}
