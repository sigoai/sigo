// The key bar above the keyboard and dictation (board IOSSettings, state keyboard).
import { useStore } from "@sigo/state/react";

import {
  dictationModeStore,
  TERMINAL_KEY_BAR_PAGE_IDS,
  terminalKeyBarPagesStore,
  type DictationMode,
  type TerminalKeyBarPageId,
} from "../storage/preferences-storage.ts";
import { TERMINAL_KEY_PAGES, type MenuOption } from "../ui/index.ts";
import { Group, PickRow, ToggleRow } from "./settings-parts.tsx";

const PAGE_NAME: Readonly<Record<TerminalKeyBarPageId, string>> = {
  common: "Common",
  control: "Control",
  symbols: "Moving around",
};

const KEYS_BY_PAGE = new Map(TERMINAL_KEY_PAGES.map(({ id, keys }) => [id, keys]));

function dictationOptions(device: string): readonly MenuOption<DictationMode>[] {
  return [
    { value: "on_device", label: `On this ${device}` },
    { value: "keyboard", label: "System keyboard" },
    { value: "off", label: "Off" },
  ];
}

export function KeyboardPage({
  device,
  canDictate,
}: {
  /** What the person holds: `iPhone`, `iPad` or `phone`. */
  readonly device: string;
  /** This build has the system's dictation. */
  readonly canDictate: boolean;
}) {
  const pages = useStore(terminalKeyBarPagesStore, (value) => value);
  const dictation = useStore(dictationModeStore, (value) => value);

  function toggle(page: TerminalKeyBarPageId, on: boolean) {
    const next = TERMINAL_KEY_BAR_PAGE_IDS.filter((id) => (id === page ? on : pages.includes(id)));
    if (next.length > 0) terminalKeyBarPagesStore.setState(next);
  }

  return (
    <>
      <Group label="Keys above the keyboard">
        {TERMINAL_KEY_BAR_PAGE_IDS.map((page) => {
          const on = pages.includes(page);
          return (
            <ToggleRow
              key={page}
              name={PAGE_NAME[page]}
              keys={KEYS_BY_PAGE.get(page)}
              on={on}
              // The last page that is on cannot be turned off, so nothing is ever left to reset.
              disabled={on && pages.length === 1}
              onChange={(next) => toggle(page, next)}
              testID={`settings-key-bar-page-${page}`}
            />
          );
        })}
      </Group>
      {canDictate && (
        <Group>
          <PickRow
            name="Dictation"
            options={dictationOptions(device)}
            value={dictation}
            onSelect={(value) => dictationModeStore.setState(value)}
            testID="settings-dictation"
          />
        </Group>
      )}
    </>
  );
}
