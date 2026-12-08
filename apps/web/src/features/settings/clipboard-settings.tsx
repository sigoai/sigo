import { useId, useState } from "react";

import {
  Alert,
  AlertDescription,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Switch,
} from "../../ui/index.ts";
import { saveTerminalAutoCopy, useTerminalAutoCopy } from "./terminal-keyboard-preferences.ts";

export function ClipboardSettings({ desktop }: { desktop: boolean }) {
  const host = desktop ? "desktop" : "web";
  const switchId = useId();
  const autoCopy = useTerminalAutoCopy(host);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function toggle(checked: boolean) {
    if (saving) return;
    setSaving(true);
    const result = await saveTerminalAutoCopy(host, checked);
    setSaving(false);
    if (result === "saved") {
      setError(undefined);
    } else if (result === "invalid") {
      setError(
        "Existing keyboard settings are corrupted or use an unsupported version, so copy-on-select could not be saved.",
      );
    } else {
      setError(
        "Could not write local settings. Confirm the app can save local data and try again.",
      );
    }
  }

  return (
    <SettingsSection title="Clipboard">
      <SettingsGroup>
        <SettingsRow
          label="Copy on select"
          description="When on, selecting text in a terminal copies it to the system clipboard. Applies only to this browser or desktop app."
          htmlFor={switchId}
        >
          <Switch
            id={switchId}
            size="md"
            checked={autoCopy}
            aria-disabled={saving}
            onCheckedChange={(checked) => void toggle(checked)}
          />
        </SettingsRow>
      </SettingsGroup>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </SettingsSection>
  );
}
