import {
  CONNECTION_STATE_COPY,
  connectionStateOf,
  formatGrantLevelLabel,
  type ConnectionRow,
  type ConnectionUse,
} from "@sigo/connectors/headless";
import { Link } from "@tanstack/react-router";
import { MoreHorizontal } from "lucide-react";

import {
  BotAvatar,
  cn,
  ConnectorMark,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../ui/index.ts";
import { openBeside } from "../../account/page-location.ts";
import { botLink } from "../../bots/bot-links.ts";
import { computerLink } from "../../environment/computer-links.ts";
import { AccountAndState } from "../connector-row.tsx";
import { atStart } from "../dialog/sign-in-target.ts";
import {
  LoadingRows,
  NoteButton,
  PageNote,
  SOFT_BUTTON,
  type ConnectorBot,
} from "./connectors-page-view.tsx";

/** What became of the last read of a computer. The rows may be from before. */
export type ComputerReading =
  | "ready"
  | "loading"
  | "offline"
  /** Listed as online, and it did not answer. */
  | "failed"
  /** This browser was never let in, and asking would raise a question on that computer. */
  | "closed";

/** One connection with the Bots that use it. */
export interface UsedConnection {
  readonly row: ConnectionRow;
  readonly uses: readonly ConnectionUse[];
}

export interface ComputerGroupProps {
  readonly environmentId: string;
  readonly name: string;
  readonly reading: ComputerReading;
  /** Undefined while the computer has never answered. */
  readonly connections: readonly UsedConnection[] | undefined;
  readonly bots: ReadonlyMap<string, ConnectorBot>;
  /** The connection that was just signed in again. */
  readonly fresh?: string | undefined;
  readonly trouble?: { readonly connectionId: string; readonly text: string } | undefined;
  readonly onTryAgain: () => void;
  readonly onReconnect: (row: ConnectionRow) => void;
  readonly onReview: (row: ConnectionRow) => void;
  readonly onDisconnect: (row: ConnectionRow) => void;
}

/** One computer: what it is signed in to, and who uses it. */
export function ComputerGroup({
  environmentId,
  name,
  reading,
  connections,
  bots,
  fresh,
  trouble,
  onTryAgain,
  ...actions
}: ComputerGroupProps) {
  const away = reading === "offline" || reading === "failed";
  return (
    <section
      aria-label={name}
      data-slot="connectors-computer"
      data-environment-id={environmentId}
      data-reading={reading}
      className="flex flex-col"
    >
      <h3 className="m-0 mb-0.5 text-label font-normal text-fg-subtle">{name}</h3>
      {away && (
        <PageNote
          slot="connectors-away"
          className="pt-1 pb-1.5"
          title={reading === "offline" ? `${name} is offline` : `${atStart(name)} did not answer`}
          body={
            reading === "offline"
              ? "Wake it or turn it on. Then its connectors can be changed."
              : "The sign-ins are kept there. Check that it is on, then try again."
          }
        >
          <NoteButton label="Try again" onPress={onTryAgain} />
        </PageNote>
      )}
      {reading === "closed" && (
        <PageNote
          slot="connectors-closed"
          className="pt-1 pb-1.5"
          title={`This browser has not opened ${name} yet`}
          body="Open it once. Then its connectors are listed here."
        >
          <Link {...computerLink(environmentId)} className={SOFT_BUTTON}>
            Open {name}
          </Link>
        </PageNote>
      )}
      {reading === "loading" && !connections && <LoadingRows />}
      {reading === "ready" && connections?.length === 0 && (
        <p className="m-0 py-2.5 text-fg-subtle">No connectors yet</p>
      )}
      <div>
        {connections?.map((connection) => (
          <ConnectionItem
            key={connection.row.connection.id}
            environmentId={environmentId}
            connection={connection}
            bots={bots}
            offline={away}
            fresh={fresh === connection.row.connection.id}
            trouble={
              trouble?.connectionId === connection.row.connection.id ? trouble.text : undefined
            }
            {...actions}
          />
        ))}
      </div>
    </section>
  );
}

function ConnectionItem({
  environmentId,
  connection: { row, uses },
  bots,
  offline,
  fresh,
  trouble,
  onReconnect,
  onReview,
  onDisconnect,
}: Pick<
  ComputerGroupProps,
  "environmentId" | "bots" | "onReconnect" | "onReview" | "onDisconnect"
> & {
  readonly connection: UsedConnection;
  readonly offline: boolean;
  readonly fresh: boolean;
  readonly trouble: string | undefined;
}) {
  const state = connectionStateOf(row, offline);
  const { label, fix } = CONNECTION_STATE_COPY[state];
  // Where the service shares repositories by its own page, a new sign-in would change nothing.
  const accessUrl = row.entry?.accessUrl;
  const named = [row.name, row.account].filter(Boolean).join(", ");
  // A service that this version does not list has nothing to sign in with.
  const fixes = fix === "Review" || row.entry || row.connection.serverUrl ? fix : undefined;
  return (
    <div
      role="group"
      aria-label={`${named}, ${label}`}
      data-slot="settings-connection"
      data-connection-id={row.connection.id}
      data-state={state}
      className={cn(
        "flex gap-3 border-line py-2.5 transition-colors duration-(--duration-slow) not-first:border-t",
        fresh && "bg-fill-selected",
      )}
    >
      <ConnectorMark mark={row.entry?.mark} quiet={offline} className="mt-px" />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={cn("truncate", offline && "text-fg-muted")}>{row.name}</span>
            <AccountAndState row={row} state={state} label={label} />
          </span>
          {fixes && (
            <button
              type="button"
              aria-label={`${fixes} ${named}`}
              onClick={() => (fixes === "Review" ? onReview(row) : onReconnect(row))}
              className={cn(SOFT_BUTTON, "mt-0.75")}
            >
              {fixes}
            </button>
          )}
          {!offline && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`More for ${named}`}
                  data-slot="connection-more"
                  className="mt-0.75 -mr-1.5 grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus aria-expanded:bg-fill-hover"
                >
                  <MoreHorizontal aria-hidden="true" className="size-3.75" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-58">
                {accessUrl !== undefined && (
                  <DropdownMenuItem onSelect={() => openBeside(accessUrl)}>
                    Choose repositories…
                  </DropdownMenuItem>
                )}
                {row.entry && accessUrl === undefined && state === "connected" && (
                  <DropdownMenuItem onSelect={() => onReconnect(row)}>
                    <span className="flex min-w-0 flex-col py-0.5">
                      <span>Sign in again</span>
                      <span className="text-label text-pretty text-fg-muted">
                        To change what {row.name} shares with Sigo
                      </span>
                    </span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => onDisconnect(row)}>Disconnect…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {(state === "changed" || state === "unreviewed") && (
          <span className="mt-0.5 block text-label text-pretty text-fg-muted">
            {state === "changed"
              ? "Its tools changed. No Bot can use it until you review them."
              : "No Bot can use it until you have read its tools."}
          </span>
        )}
        {trouble !== undefined && (
          <span role="alert" className="mt-0.5 block text-label text-pretty text-danger">
            {trouble}
          </span>
        )}
        <div className="mt-1.5 flex flex-wrap gap-x-4.5 gap-y-1 text-label text-fg-subtle">
          {uses.map(({ botId, level }) => {
            const bot = bots.get(botId);
            const levelText = formatGrantLevelLabel(level);
            return bot ? (
              <Link
                key={botId}
                {...botLink(environmentId, botId)}
                search={{ connectors: "show" }}
                className="inline-flex max-w-full items-center gap-1.5 rounded-inner text-fg-subtle! no-underline outline-none hover:underline focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <BotAvatar
                  seed={bot.avatar.seed}
                  tone={bot.avatar.tone}
                  size="xs"
                  className="size-3.5"
                  muted={offline}
                />
                <span className={cn("truncate", offline ? "text-fg-muted" : "text-fg")}>
                  {bot.name}
                </span>
                <span className="flex-none">{levelText}</span>
              </Link>
            ) : (
              <span key={botId}>
                {UNKNOWN_BOT} {levelText}
              </span>
            );
          })}
          {uses.length === 0 && <span>No Bot uses it</span>}
        </div>
      </div>
    </div>
  );
}

/** Its computer has said who may use a sign-in, and not yet what its Bots are called. */
export const UNKNOWN_BOT = "A Bot";
