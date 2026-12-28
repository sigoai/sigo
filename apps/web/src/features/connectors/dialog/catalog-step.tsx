import {
  atStart,
  connectionStateOf,
  filterCatalog,
  type BotConnectionRow,
  type CatalogList,
  type ConnectorKind,
} from "@sigo/connectors/headless";
import { ChevronRight, Search, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn, ConnectorMark, thinScrollPointer } from "../../../ui/index.ts";
import { Choices } from "./choices.tsx";
import { whoUses, type ConnectorPlace, type SignInTarget } from "./sign-in-target.ts";
import {
  SMALL_BUTTON,
  SMALL_BUTTON_TONE,
  STEP_INPUT,
  STEP_INPUT_WELL,
  StepTitle,
} from "./step-frame.tsx";

const ROW = "flex min-h-13.5 w-full items-center gap-3.5 rounded-row px-2.5 py-1.5 text-left";

/**
 * What the Bot could use: first what the computer is signed in to already, then the services, and
 * `Add by URL` always at the bottom.
 */
export function CatalogStep({
  list,
  place,
  onTurnOn,
  onSignIn,
  onAddByUrl,
  onClose,
  initial,
}: {
  readonly list: CatalogList;
  readonly place: ConnectorPlace;
  readonly onTurnOn: (row: BotConnectionRow) => void;
  readonly onSignIn: (target: SignInTarget) => void;
  readonly onAddByUrl: () => void;
  readonly onClose: () => void;
  readonly initial?: { readonly typed?: string; readonly kind?: ConnectorKind } | undefined;
}) {
  const [typed, setTyped] = useState(initial?.typed ?? "");
  const [kind, setKind] = useState<ConnectorKind | undefined>(initial?.kind);
  const { unused, services } = filterCatalog(list, typed, kind);

  return (
    <div data-slot="connector-catalog" className="flex h-158 max-h-full min-h-0 flex-col">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute top-4.5 right-4.5 grid size-7 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <X aria-hidden="true" className="size-3.75" />
      </button>
      <StepTitle>Add a connector</StepTitle>
      <p className="m-0 mt-1 text-body leading-5 text-pretty text-fg-muted">
        Choose what {whoUses(place)} may use. Sign-ins stay on {place.computerName}.
      </p>
      <div className={cn(STEP_INPUT_WELL, "mt-4 flex-none")}>
        <Search aria-hidden="true" className="size-3.75 flex-none text-fg-subtle" />
        <input
          type="search"
          aria-label="Search services"
          placeholder="Search services"
          autoFocus
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className={cn(STEP_INPUT, "[&::-webkit-search-cancel-button]:hidden")}
        />
      </div>
      {list.kinds.length > 0 && (
        <Choices
          label="Kind of service"
          options={["All" as const, ...list.kinds].map((name) => ({ value: name, label: name }))}
          value={kind ?? "All"}
          onChange={(next) => setKind(next === "All" ? undefined : next)}
          className="mt-2.5"
        />
      )}
      <div
        {...thinScrollPointer}
        className="thin-scroll -mx-2.5 mt-3.5 flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto"
      >
        {unused.length > 0 && (
          <Group name={`Already on ${place.computerName}`}>
            {unused.map(({ row, detail, another }) => (
              <CatalogRow
                key={row.connection.id}
                id={row.entry?.id}
                mark={row.entry?.mark}
                name={row.name}
                detail={detail}
              >
                {another && row.entry && (
                  <AnotherAccount entry={row.entry} onSignIn={onSignIn} inUse={undefined} />
                )}
                {connectionStateOf(row) === "expired" && row.entry ? (
                  <RowButton
                    label="Reconnect"
                    name={row.name}
                    onPress={() => row.entry && onSignIn({ entry: row.entry, reconnect: row })}
                  />
                ) : (
                  <RowButton label="Turn on" name={row.name} onPress={() => onTurnOn(row)} />
                )}
              </CatalogRow>
            ))}
          </Group>
        )}
        {services.length > 0 && (
          <Group name="Services">
            {services.map(({ entry, inUse }) => (
              <CatalogRow
                key={entry.id}
                id={entry.id}
                mark={entry.mark}
                name={entry.name}
                detail={
                  inUse
                    ? `${atStart(whoUses(place))} uses ${inUse.account || "it"}`
                    : entry.description
                }
              >
                {inUse && <AnotherAccount entry={entry} onSignIn={onSignIn} inUse={inUse} />}
                {inUse === undefined && (
                  <RowButton
                    label="Connect"
                    name={entry.name}
                    onPress={() => onSignIn({ entry })}
                  />
                )}
                {inUse && connectionStateOf(inUse) === "expired" && (
                  <RowButton
                    label="Reconnect"
                    name={entry.name}
                    onPress={() => onSignIn({ entry, reconnect: inUse })}
                  />
                )}
              </CatalogRow>
            ))}
          </Group>
        )}
        {unused.length + services.length === 0 && (
          <p role="status" className="m-0 px-10 pt-14 text-center">
            <b className="block text-body-xl leading-5.5 font-semibold text-fg">
              No service called “{typed.trim()}”
            </b>
            <span className="text-body leading-5 text-fg-muted">
              If it has an MCP server, you can add it by its address.
            </span>
          </p>
        )}
      </div>
      <button
        type="button"
        data-slot="connector-add-by-url"
        onClick={onAddByUrl}
        className={cn(
          ROW,
          "-mx-2.5 mt-2 w-auto flex-none cursor-pointer border-0 bg-transparent transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
        )}
      >
        <ConnectorMark mark={undefined} className="size-5" />
        <RowText name="Add by URL" detail="A service that is not listed, or one of your own" />
        <ChevronRight aria-hidden="true" className="size-3.25 flex-none text-fg-subtle" />
      </button>
    </div>
  );
}

function Group({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <section aria-label={name}>
      <h3 className="m-0 px-2.5 text-label leading-5 font-medium text-fg-muted">{name}</h3>
      <ul className="m-0 list-none p-0">{children}</ul>
    </section>
  );
}

function CatalogRow({
  id,
  mark,
  name,
  detail,
  children,
}: {
  readonly id: string | undefined;
  readonly mark: string | undefined;
  readonly name: string;
  readonly detail: string;
  readonly children: ReactNode;
}) {
  return (
    <li data-slot="connector-catalog-row" data-connector-id={id} className={ROW}>
      <ConnectorMark mark={mark} className="size-5" />
      <RowText name={name} detail={detail} />
      {children}
    </li>
  );
}

function RowText({ name, detail }: { readonly name: string; readonly detail: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-body leading-5 font-medium text-fg">{name}</span>
      <span className="block truncate text-label text-fg-muted" title={detail}>
        {detail}
      </span>
    </span>
  );
}

function RowButton({
  label,
  name,
  onPress,
}: {
  readonly label: string;
  readonly name: string;
  readonly onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`${label} ${name}`}
      onClick={onPress}
      className={cn(SMALL_BUTTON, SMALL_BUTTON_TONE.soft)}
    >
      {label}
    </button>
  );
}

function AnotherAccount({
  entry,
  inUse,
  onSignIn,
}: SignInTarget & { readonly onSignIn: (target: SignInTarget) => void }) {
  return (
    <button
      type="button"
      aria-label={`Connect another account of ${entry.name}`}
      onClick={() => onSignIn({ entry, inUse })}
      className={cn(SMALL_BUTTON, SMALL_BUTTON_TONE.quiet)}
    >
      Connect another account
    </button>
  );
}
