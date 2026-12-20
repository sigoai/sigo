import { webKeyboardHost, type TerminalOptionMode } from "@sigo/keymap";
import { useId, useState, type ReactNode } from "react";

import { SegmentedToggleGroup, SegmentedToggleGroupItem, SettingsRow } from "../../ui/index.ts";
import { effectiveOptionMode, useOptionSideCapability } from "../workbench/terminal-option-keys.ts";
import { saveTerminalOptionMode, useTerminalOptionMode } from "./terminal-keyboard-preferences.ts";

// TerminalOptionSettings (decision 0159): one row per Option key in Shortcuts > Terminal input, each a two-way segmented
// control. The saved mode is one of four (native, left, right, both), which is exactly these two choices. Until left and
// right Option are told apart the sides cannot differ, so one "Option keys" row sets both and a note says how to unlock each.

// oxlint-disable-next-line sigo/derive-from-schema -- Option key sides are unrelated to layout MovePaneZone.
type Side = "left" | "right";

const ALT_SIDES: Readonly<Record<TerminalOptionMode, readonly Side[]>> = {
  native: [],
  leftAlt: ["left"],
  rightAlt: ["right"],
  bothAlt: ["left", "right"],
};

const EXPLAIN = "Alt is what terminal programs read for shortcuts like Alt+B";

function modeFor(left: boolean, right: boolean): TerminalOptionMode {
  if (left && right) return "bothAlt";
  if (left) return "leftAlt";
  return right ? "rightAlt" : "native";
}

export function OptionSettings({ host }: { host: "desktop" | "web" }) {
  if (webKeyboardHost(navigator.userAgent).platform !== "macos") return null;
  return <MacOptionSettings host={host} />;
}

function MacOptionSettings({ host }: { host: "desktop" | "web" }) {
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
          ? "Saved keyboard settings are corrupted or use an unsupported version, so the Option keys couldn't be saved"
          : "Couldn't save the Option keys. Check that the app can save local data, then try again",
    );
  }

  const alt = (side: Side) => ALT_SIDES[active].includes(side);
  const explain = error ? (
    <span role="alert" className="text-danger">
      {error}
    </span>
  ) : (
    EXPLAIN
  );
  if (!capable) {
    const [saved] = ALT_SIDES[mode];
    return (
      <>
        <OptionKeyRow
          title="Option keys"
          description={explain}
          alt={active === "bothAlt"}
          disabled={saving}
          onChange={(on) => void change(on ? "bothAlt" : "native")}
        />
        <p className="m-0 pt-2.5 text-label text-fg-subtle">
          {active !== mode && saved
            ? `Saved: ${saved} Option acts as Alt. It takes effect once Sigo tells left and right apart: press each Option key once in a terminal`
            : "To set each side on its own, press each Option key once in a terminal so Sigo can tell them apart"}
        </p>
      </>
    );
  }
  return (
    <>
      <OptionKeyRow
        title="Left Option key"
        description={explain}
        alt={alt("left")}
        disabled={saving}
        onChange={(on) => void change(modeFor(on, alt("right")))}
      />
      <OptionKeyRow
        title="Right Option key"
        alt={alt("right")}
        disabled={saving}
        onChange={(on) => void change(modeFor(alt("left"), on))}
      />
    </>
  );
}

function OptionKeyRow({
  title,
  description,
  alt,
  disabled,
  onChange,
}: {
  title: string;
  description?: ReactNode;
  alt: boolean;
  disabled: boolean;
  onChange: (alt: boolean) => void;
}) {
  const titleId = useId();
  return (
    <SettingsRow label={<span id={titleId}>{title}</span>} description={description}>
      <SegmentedToggleGroup
        type="single"
        segmentSize="sm"
        aria-labelledby={titleId}
        className="w-58"
        value={alt ? "alt" : "characters"}
        disabled={disabled}
        onValueChange={(value) => {
          // Clicking the selected segment reports "", which changes nothing.
          if (value) onChange(value === "alt");
        }}
      >
        <SegmentedToggleGroupItem value="characters" className="flex-1">
          Types characters
        </SegmentedToggleGroupItem>
        <SegmentedToggleGroupItem value="alt" className="flex-1">
          Acts as Alt
        </SegmentedToggleGroupItem>
      </SegmentedToggleGroup>
    </SettingsRow>
  );
}
