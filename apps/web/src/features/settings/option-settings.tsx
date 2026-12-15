import { terminalOptionModeSchema, webKeyboardHost, type TerminalOptionMode } from "@sigo/keymap";
import { useId, useState } from "react";

import { SettingsRow } from "../../ui/index.ts";
import { effectiveOptionMode, useOptionSideCapability } from "../workbench/terminal-option-keys.ts";
import { SettingsValueMenu } from "./settings-value-menu.tsx";
import { saveTerminalOptionMode, useTerminalOptionMode } from "./terminal-keyboard-preferences.ts";

// TerminalOptionSettings (decision 0140): one value-menu row in Shortcuts > Terminal input. Its second line says what
// the current choice does; side-specific choices stay in the menu, disabled, until left and right Option are told apart.

const options: Record<TerminalOptionMode, string> = {
  native: "Both sides native",
  leftAlt: "Left side only as Alt",
  rightAlt: "Right side only as Alt",
  bothAlt: "Both sides as Alt",
};

const effects: Record<TerminalOptionMode, string> = {
  native: "Option types characters and accents from your keyboard layout",
  leftAlt: "Left Option sends terminal Alt combinations; right types accents",
  rightAlt: "Right Option sends terminal Alt combinations; left types accents",
  bothAlt: "Both Option keys send terminal Alt combinations",
};

export function OptionSettings({ host }: { host: "desktop" | "web" }) {
  if (webKeyboardHost(navigator.userAgent).platform !== "macos") return null;
  return <MacOptionSettings host={host} />;
}

function MacOptionSettings({ host }: { host: "desktop" | "web" }) {
  const id = useId();
  const mode = useTerminalOptionMode(host);
  const capable = useOptionSideCapability(host);
  const active = effectiveOptionMode(mode, capable);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function change(value: TerminalOptionMode) {
    if (saving || value === mode || effectiveOptionMode(value, capable) !== value) return;
    setSaving(true);
    const result = await saveTerminalOptionMode(host, value);
    setSaving(false);
    setError(
      result === "saved"
        ? undefined
        : result === "invalid"
          ? "Saved keyboard settings are corrupted or use an unsupported version, so the Option key could not be saved."
          : "Could not save the Option key. Check that the app can write local data and try again.",
    );
  }

  let line = effects[active];
  if (active !== mode)
    line = `Saved "${options[mode]}"; native until left and right are told apart`;
  else if (!capable && active === "native") line = "Left and right Option are not told apart yet";

  return (
    <SettingsRow
      label="Option key"
      htmlFor={id}
      description={
        error ? (
          <span role="alert" className="text-danger">
            {error}
          </span>
        ) : (
          <span className={active === mode ? undefined : "text-fg-muted"}>{line}</span>
        )
      }
    >
      <SettingsValueMenu
        id={id}
        label="Option key"
        value={active}
        choices={terminalOptionModeSchema.options.map((value) => ({
          value,
          label: options[value],
          disabled: effectiveOptionMode(value, capable) !== value,
        }))}
        onValueChange={(value) => void change(value)}
        {...(!capable && {
          note: "One side only needs left and right Option told apart. Press each Option key once in a terminal.",
        })}
      />
    </SettingsRow>
  );
}
