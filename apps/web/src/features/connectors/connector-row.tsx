import type { ConnectionGrantLevel } from "@sigo/connectors/contract";
import {
  CONNECTION_STATE_COPY,
  formatGrantLevelLabel,
  grantLevelsOf,
  type ConnectionRow,
  type ConnectionState,
} from "@sigo/connectors/headless";
import { ChevronsUpDown } from "lucide-react";
import type { ReactNode } from "react";

import {
  cn,
  ConnectorMark,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { openBeside } from "../account/page-location.ts";
import { BOT_SETTINGS_PILL_ACTION_CLASS } from "../bots/bot-settings-section.tsx";

/**
 * One connection of a computer (decision 0218): the service, under it the account and the state in
 * words. Bot settings put the level at the right of the name; the Connectors page of Settings puts
 * the Bots that use it under the row.
 */
export function ConnectorRow({
  row,
  state,
  off = false,
  fresh = false,
  end,
  action,
  aside,
  why,
  trouble,
}: {
  readonly row: ConnectionRow;
  readonly state: ConnectionState;
  /** The Bot does not use it, which its row says instead of the state. */
  readonly off?: boolean | undefined;
  /** It was made just now, and is lit for a moment. */
  readonly fresh?: boolean | undefined;
  /** At the right of the name, such as `ConnectorLevelMenu`. */
  readonly end?: ReactNode;
  /** The one button on the line of the state: what fixes it, or `Undo`. */
  readonly action?: ReactNode;
  /** A button beside the whole row, such as `Turn on`. */
  readonly aside?: ReactNode;
  readonly why?: string | undefined;
  /** Why the last change was not kept. */
  readonly trouble?: string | undefined;
}) {
  const quiet = off || state === "offline";
  const label = off ? formatGrantLevelLabel("off") : CONNECTION_STATE_COPY[state].label;
  return (
    <div
      ref={fresh ? showRow : undefined}
      role="group"
      aria-label={[row.name, row.account, label].filter(Boolean).join(", ")}
      data-slot="connector-row"
      data-connector-id={row.connection.connectorId}
      data-connection-id={row.connection.id}
      data-state={off ? "off" : state}
      className={cn(
        "flex gap-2.5 rounded-row px-2 py-1.5 transition-colors duration-(--duration-slow)",
        fresh && "bg-fill-selected",
      )}
    >
      <ConnectorMark mark={row.entry?.mark} quiet={quiet} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2.5">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-body leading-5",
              quiet ? "text-fg-muted" : "text-fg",
            )}
          >
            {row.name}
          </span>
          {end}
        </span>
        <span className="flex items-center gap-2.5">
          <AccountAndState row={row} state={off ? undefined : state} label={label} />
          {action}
        </span>
        {why !== undefined && (
          <span className="mt-0.5 text-label text-pretty text-fg-muted">{why}</span>
        )}
        {trouble !== undefined && (
          <span role="alert" className="mt-0.5 text-label text-pretty text-danger">
            {trouble}
          </span>
        )}
      </span>
      {aside && <span className="self-center">{aside}</span>}
    </div>
  );
}

/** The second line of a connection: whose account it is, and the state in words. */
export function AccountAndState({
  row,
  state,
  label,
}: {
  readonly row: ConnectionRow;
  /** Undefined where `label` says something else than the state. */
  readonly state: ConnectionState | undefined;
  readonly label: string;
}) {
  return (
    <span className="flex min-w-0 flex-1 text-label whitespace-nowrap text-fg-subtle">
      {row.account && (
        <>
          <span className="truncate" title={row.account}>
            {row.account}
          </span>
          <span className="flex-none whitespace-pre"> · </span>
        </>
      )}
      <span
        className={cn(
          "flex-none",
          state === "expired" && "text-danger",
          (state === "changed" || state === "unreviewed") && "text-fg",
        )}
      >
        {label}
      </span>
    </span>
  );
}

function showRow(node: HTMLElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

/** The small button of a row. The service is part of its name for a screen reader. */
export function ConnectorRowButton({
  label,
  row,
  takesFocus = false,
  onPress,
}: {
  readonly label: "Reconnect" | "Review" | "Undo" | "Turn on";
  readonly row: ConnectionRow;
  /** It stands where the pressed control was, so the focus goes to it. */
  readonly takesFocus?: boolean | undefined;
  readonly onPress: () => void;
}) {
  return (
    <button
      type="button"
      ref={takesFocus ? focusOnce : undefined}
      aria-label={[`${label} ${row.name}`, label === "Turn on" && row.account]
        .filter(Boolean)
        .join(", ")}
      onClick={onPress}
      className={BOT_SETTINGS_PILL_ACTION_CLASS}
    >
      {label}
    </button>
  );
}

function focusOnce(node: HTMLElement | null) {
  // Somebody who has moved on keeps the focus.
  if (node && (document.activeElement === null || document.activeElement === document.body))
    node.focus({ preventScroll: true });
}

const LEVEL_HELP: Readonly<Record<Exclude<ConnectionGrantLevel, "off">, string>> = {
  write: "Also makes changes. Asks you before it sends or deletes.",
  read: "Looks things up. Can’t change anything.",
};

/** What the Bot may do with a connection. */
export function ConnectorLevelMenu({
  row,
  level,
  botName,
  computerName,
  locked = false,
  onChangeLevel,
  onUseAnother,
}: {
  readonly row: ConnectionRow;
  readonly level: Exclude<ConnectionGrantLevel, "off">;
  readonly botName: string;
  readonly computerName: string;
  /** Its computer is offline. */
  readonly locked?: boolean | undefined;
  readonly onChangeLevel: (level: ConnectionGrantLevel) => void;
  /** Only for a service of the catalog. */
  readonly onUseAnother?: (() => void) | undefined;
}) {
  const words = formatGrantLevelLabel(level);
  const accessUrl = row.entry?.accessUrl;
  if (locked) return <span className="flex-none text-body leading-5 text-fg-subtle">{words}</span>;
  // The widest first; `off` is `Turn off`, which stands apart.
  const levels = grantLevelsOf(row.connection.kind)
    .filter((option) => option !== "off")
    .toReversed();
  return (
    <DropdownMenu>
      {/* Taller than its line, upwards into the padding of the row, so that it is easy to hit. */}
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`What ${botName} may do with ${row.name}: ${words}`}
          data-slot="connector-level"
          data-level={level}
          className="-mt-1.5 -mr-1 inline-flex h-6.5 flex-none cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent p-0 pt-1.5 text-body leading-5 whitespace-nowrap text-fg-subtle transition-colors outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {words}
          <ChevronsUpDown aria-hidden="true" className="size-3 flex-none" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuRadioGroup
          value={level}
          onValueChange={(value) => {
            const next = levels.find((option) => option === value);
            if (next && next !== level) onChangeLevel(next);
          }}
        >
          {levels.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              <LevelText label={formatGrantLevelLabel(option)} help={LEVEL_HELP[option]} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {onUseAnother && (
          <DropdownMenuItem onSelect={onUseAnother}>Use another account…</DropdownMenuItem>
        )}
        {accessUrl !== undefined && (
          <DropdownMenuItem onSelect={() => openBeside(accessUrl)}>
            Choose repositories…
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => onChangeLevel("off")}>
          <LevelText
            label="Turn off"
            help={`Only for ${botName}. The sign-in stays on ${computerName}.`}
          />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LevelText({ label, help }: { readonly label: string; readonly help: string }) {
  return (
    <span className="flex min-w-0 flex-col py-1.25">
      <span>{label}</span>
      <span className="text-label text-pretty text-fg-muted">{help}</span>
    </span>
  );
}
