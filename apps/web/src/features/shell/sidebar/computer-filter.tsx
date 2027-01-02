import { foldTailLabel } from "@sigo/commands/agent-groups";
import { isRelayId, type AccountEnvironments } from "@sigo/relay/contract";
import { createPersistedStore, type PersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { Cloud, Laptop, Layers, ListFilter } from "lucide-react";
import { useEffect, useRef } from "react";
import { z } from "zod";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../ui/index.ts";
import { localPreferenceStorage } from "../../preferences/local-preference-storage.ts";
import { paletteAccountKey, type PaletteAccount } from "../../preferences/palette-account.ts";
import { iconButtonClass } from "./sidebar-row.ts";

const stores = new Map<string, PersistedStore<string>>();

function filterStore(account: PaletteAccount) {
  const key = paletteAccountKey(account);
  const existing = stores.get(key);
  if (existing) return existing;
  const store = createPersistedStore({
    key: {
      name: `sigo:sidebar-computer:v1:${paletteAccountKey(account)}`,
      medium: "localStorage",
      retention: "service",
    },
    storage: localPreferenceStorage,
    schema: z.string().refine((value) => value === "" || isRelayId(value)),
    defaultValue: "",
  });
  stores.set(key, store);
  return store;
}

type Computer = AccountEnvironments["environments"][number];

/** A choice narrows the list without moving the page. Opening a different computer follows it. */
export function useComputerFilter(
  account: PaletteAccount,
  computers: readonly Computer[] | undefined,
  opened: string | undefined,
) {
  const store = filterStore(account);
  const selected = useStore(store, (value) => value);
  const shown = computers?.find(({ id }) => id === selected);
  const lastOpened = useRef(opened);
  useEffect(() => {
    if (!computers) return;
    const previous = store.getState();
    if (
      previous &&
      opened &&
      opened !== lastOpened.current &&
      opened !== previous &&
      computers.some(({ id }) => id === opened)
    ) {
      chooseComputer(store, opened);
    }
    lastOpened.current = opened;
  }, [computers, opened, store]);
  useEffect(() => store.rehydrate(), [store]);
  return { shown, choose: (id: string) => chooseComputer(store, id) };
}

function chooseComputer(store: ReturnType<typeof filterStore>, id: string) {
  try {
    store.setState(id);
  } catch {
    // A browser that blocks storage keeps the previous filter.
  }
}

export function ComputerFilter({
  computers,
  filter: { shown, choose },
  needs,
}: {
  computers: readonly Computer[];
  filter: ReturnType<typeof useComputerFilter>;
  needs: ReadonlyMap<string, number>;
}) {
  if (computers.length < 2) return null;
  const label = `Filter by computer: ${shown?.name ?? "All computers"}`;
  const hidden = shown
    ? computers.reduce((sum, { id }) => sum + (shown.id === id ? 0 : (needs.get(id) ?? 0)), 0)
    : 0;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(iconButtonClass, "relative size-6")}
        >
          <ListFilter aria-hidden="true" className="size-3.5" />
          {hidden > 0 && (
            <span
              role="img"
              aria-label={`${foldTailLabel(hidden, 0)} on other computers`}
              className="absolute top-0.5 right-0.5 size-1.75 rounded-capsule bg-status-attention"
            />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={shown?.id ?? ""} onValueChange={choose}>
          <DropdownMenuRadioItem value="">
            <Layers aria-hidden="true" />
            All computers
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          {computers.map(({ id, name, online, origin }) => {
            const Icon = origin?.kind === "cloud" ? Cloud : Laptop;
            const note = foldTailLabel(needs.get(id) ?? 0, 0) || (online ? "" : "Offline");
            return (
              <DropdownMenuRadioItem value={id} key={id}>
                <Icon aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {note && <span className="text-label text-fg-subtle">{note}</span>}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
