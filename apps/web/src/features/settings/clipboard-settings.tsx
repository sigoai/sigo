import { useId, useState } from "react";

import { SettingsRow, Switch } from "../../ui/index.ts";
import { saveTerminalAutoCopy, useTerminalAutoCopy } from "./terminal-keyboard-preferences.ts";

/** Shortcuts > Terminal input "Copy on select" row; a save error replaces its second line. */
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
        "Saved keyboard settings are corrupted or use an unsupported version, so copy on select couldn't be saved",
      );
    } else {
      setError(
        "Couldn't save copy on select. Check that the app can save local data, then try again",
      );
    }
  }

  return (
    <SettingsRow
      label="Copy on select"
      description={
        error ? (
          <span role="alert" className="text-danger">
            {error}
          </span>
        ) : (
          `Selecting text in a terminal copies it, in this ${desktop ? "app" : "browser"} only`
        )
      }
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
  );
}
