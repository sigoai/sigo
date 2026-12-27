import { type Accessor, computed } from "nsh";
import type { UpdaterSnapshot } from "sigo-native";

import { SettingsButton, SettingsRow } from "../ui/index.ts";
import { openReleaseNotes, runUpdateAction } from "./update-actions.ts";
import { updateStatus } from "./update-words.ts";

/** Where this copy of Sigo stands, and its one action (`DeskSettingsGeneral.dc.html`). */
export function UpdateStatusRow(props: { readonly updater: Accessor<UpdaterSnapshot> }) {
  const status = computed(() => updateStatus(props.updater()));
  // The percent changes a hundred times during a download. Only its text follows it.
  const run = computed(() => status().action?.run);
  return (
    <SettingsRow
      testID="desktop-update-status"
      title={status().title}
      value={status().value}
      description={status().description}
      tone={status().failed ? "danger" : "default"}
      descriptionTestID="desktop-update-description"
    >
      {() =>
        status().notes ? (
          <SettingsButton
            testID="desktop-update-notes"
            label="Release notes"
            onPress={openReleaseNotes}
          />
        ) : null
      }
      {() => {
        const action = run();
        if (!action) return null;
        return (
          <SettingsButton
            testID="desktop-update-action"
            variant={status().action?.main ? "primary" : "plain"}
            label={status().action?.label ?? ""}
            onPress={() => void runUpdateAction(action)}
          />
        );
      }}
    </SettingsRow>
  );
}
