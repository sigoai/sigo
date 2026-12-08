import { terminalOptionModeSchema, webKeyboardHost, type TerminalOptionMode } from "@sigo/keymap";
import { useId, useState, useSyncExternalStore } from "react";

import {
  Alert,
  AlertDescription,
  RadioGroup,
  RadioGroupRow,
  SettingsGroup,
  SettingsSection,
} from "../../ui/index.ts";
import {
  canIdentifyOptionSides,
  effectiveOptionMode,
  subscribeOptionSideCapability,
} from "../workbench/terminal-option-keys.ts";
import { saveTerminalOptionMode, useTerminalOptionMode } from "./terminal-keyboard-preferences.ts";

const options: Record<TerminalOptionMode, string> = {
  native: "Both sides native",
  leftAlt: "Left side only as Alt",
  rightAlt: "Right side only as Alt",
  bothAlt: "Both sides as Alt",
};

export function OptionSettings({ host }: { host: "desktop" | "web" }) {
  if (webKeyboardHost(navigator.userAgent).platform !== "macos") return null;
  return <MacOptionSettings host={host} />;
}

function MacOptionSettings({ host }: { host: "desktop" | "web" }) {
  const help = useId();
  const limitation = useId();
  const saved = useId();
  const mode = useTerminalOptionMode(host);
  const capable = useSyncExternalStore(subscribeOptionSideCapability, () =>
    canIdentifyOptionSides(host),
  );
  const active = effectiveOptionMode(mode, capable);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function change(value: string) {
    if (saving) return;
    const parsed = terminalOptionModeSchema.safeParse(value);
    if (!parsed.success || effectiveOptionMode(parsed.data, capable) !== parsed.data) return;
    setSaving(true);
    const result = await saveTerminalOptionMode(host, parsed.data);
    setSaving(false);
    setError(
      result === "saved"
        ? undefined
        : result === "invalid"
          ? "Existing keyboard settings are corrupted or use an unsupported version, so Option settings could not be saved."
          : "Could not save local Option settings. Confirm the app can write local data and try again.",
    );
  }

  return (
    <SettingsSection title="Option key" data-slot="option-settings">
      <SettingsGroup className="gap-2 p-panel-p">
        <p id={help} className="m-0 text-body text-fg-muted">
          Native mode types characters and accents using the keyboard layout. When set to Alt, that
          side's Option key sends terminal Alt combinations. If the layout character cannot be
          confirmed, native input is kept.
        </p>
        <RadioGroup
          aria-label="Option key"
          aria-describedby={[help, !capable && limitation, active !== mode && saved]
            .filter(Boolean)
            .join(" ")}
          value={active}
          aria-busy={saving}
          onValueChange={(value) => void change(value)}
          className="-mx-2 gap-0.5"
        >
          {terminalOptionModeSchema.options.map((value) => (
            <RadioGroupRow
              key={value}
              value={value}
              className="min-h-8 py-1 hover:bg-fill-hover disabled:text-fg-disabled disabled:opacity-100"
              disabled={effectiveOptionMode(value, capable) !== value}
              onClick={
                value === "native" && active !== mode ? () => void change("native") : undefined
              }
            >
              {options[value]}
            </RadioGroupRow>
          ))}
        </RadioGroup>
        {!capable && (
          <p id={limitation} className="m-0 text-body text-fg-muted">
            The current host cannot yet tell left and right Option apart. Press and release left and
            right Option separately in the terminal input area. Until confirmed, you can only choose
            both sides native or both sides as Alt.
          </p>
        )}
        {active !== mode && (
          <p id={saved} className="m-0 text-body text-fg-muted">
            Saved "{options[mode]}". Both sides are currently treated as native; the choice is
            restored once side-specific support returns.
          </p>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </SettingsGroup>
    </SettingsSection>
  );
}
