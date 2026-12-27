import type { BotAvatarTone } from "@sigo/bots/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode, type Ref } from "react";

import { BotAvatar, cn, Skeleton } from "../../../ui/index.ts";
import { botLink } from "../../bots/bot-links.ts";

// The parts of `Connectors` in Settings that are not a computer (DeskConnectors board, decision 0218).

const PAGE_BUTTON =
  "inline-flex h-7 flex-none cursor-pointer items-center justify-center rounded-capsule border-0 px-3 text-body whitespace-nowrap no-underline transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus";
export const SOFT_BUTTON = cn(
  PAGE_BUTTON,
  "bg-fill-regular font-medium text-fg hover:bg-fill-strong",
);
const QUIET_BUTTON = cn(PAGE_BUTTON, "bg-transparent text-fg-muted hover:bg-fill-hover");

/** After this the page says that it still waits. */
const SLOW_MS = 5_000;

/** The page. `rootRef` takes the keyboard when the row that had it is gone. */
export function ConnectorsPageFrame({
  rootRef,
  children,
}: {
  readonly rootRef?: Ref<HTMLDivElement>;
  readonly children: ReactNode;
}) {
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-slot="connectors-settings-page"
      className="flex flex-col gap-6.5 text-body leading-4.5 text-fg outline-none"
    >
      {children}
    </div>
  );
}

/** What happened, what it means, and what to do about it. */
export function PageNote({
  title,
  body,
  slot,
  className,
  children,
}: {
  readonly title: string;
  readonly body: string;
  readonly slot: string;
  readonly className?: string | undefined;
  /** The buttons. */
  readonly children?: ReactNode;
}) {
  return (
    <div
      role="status"
      data-slot={slot}
      className={cn("flex items-center gap-2 pb-0.5 max-sm:flex-wrap", className)}
    >
      <span className="min-w-0 flex-1 pr-3">
        <span className="block font-semibold">{title}</span>
        <span className="mt-0.5 block text-label text-pretty text-fg-muted">{body}</span>
      </span>
      {children}
    </div>
  );
}

export function NoteButton({
  label,
  quiet = false,
  onPress,
}: {
  readonly label: string;
  readonly quiet?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <button type="button" onClick={onPress} className={quiet ? QUIET_BUTTON : SOFT_BUTTON}>
      {label}
    </button>
  );
}

/** What is left to do at the service after `Disconnect`. */
export function LeftoverNote({
  title,
  body,
  service,
  url,
  onDismiss,
}: {
  readonly title: string;
  readonly body: string;
  readonly service: string;
  /** The page of the service that lists its sign-ins, when Sigo knows it. */
  readonly url: string | undefined;
  readonly onDismiss: () => void;
}) {
  return (
    <PageNote slot="connectors-leftover" title={title} body={body}>
      <NoteButton label="Dismiss" quiet onPress={onDismiss} />
      {url !== undefined && (
        <a href={url} target="_blank" rel="noopener noreferrer" className={SOFT_BUTTON}>
          Open {service}
        </a>
      )}
    </PageNote>
  );
}

const BARS = ["w-[34%]", "w-[26%]", "w-[40%]"] as const;

export function ConnectorsLoading({
  slow: drawn,
  onTryAgain,
}: {
  /** Whether the wait was long. The Gallery draws both; the page finds out by itself. */
  readonly slow?: boolean | undefined;
  readonly onTryAgain: () => void;
}) {
  const [slow, setSlow] = useState(drawn ?? false);
  useEffect(() => {
    if (drawn !== undefined) return undefined;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [drawn]);
  return (
    <>
      {slow && (
        <PageNote
          slot="connectors-slow"
          title="Still waiting for your computers"
          body="Sign-ins are kept on them, so Sigo has to ask each one."
        >
          <NoteButton label="Try again" onPress={onTryAgain} />
        </PageNote>
      )}
      <LoadingRows />
    </>
  );
}

export function LoadingRows() {
  return (
    <div role="group" aria-label="Loading connectors" aria-busy="true">
      {BARS.map((width) => (
        <div
          key={width}
          aria-hidden="true"
          className="flex h-13 items-center border-line not-first:border-t"
        >
          <Skeleton className={cn("h-2 rounded-capsule bg-fill-regular", width)} />
        </div>
      ))}
    </div>
  );
}

export function ConnectorsFailed({ onTryAgain }: { readonly onTryAgain: () => void }) {
  return (
    <PageNote
      slot="connectors-error"
      title="The connectors could not be loaded"
      body="Check your network. Your Bots are not affected."
    >
      <NoteButton label="Try again" onPress={onTryAgain} />
    </PageNote>
  );
}

/** A Bot as this page names it. */
export interface ConnectorBot {
  readonly id: string;
  readonly environmentId: string;
  readonly name: string;
  readonly avatar: { readonly seed: number; readonly tone: BotAvatarTone };
}

/** Nothing is added here: a sign-in begins with the Bot that needs it. */
export function ConnectorsEmpty({
  bots,
}: {
  readonly bots: readonly (ConnectorBot & { readonly computerName: string })[];
}) {
  return (
    <>
      <div data-slot="connectors-empty">
        <h3 className="m-0 text-body-lg leading-5 font-semibold">No connectors yet</h3>
        <p className="m-0 mt-1 text-pretty text-fg-muted">
          With one, a Bot can read and change things in services like GitHub and Linear.{" "}
          {bots.length > 0 ? "Which Bot needs one first?" : "Create a Bot first."}
        </p>
      </div>
      {bots.length > 0 && (
        <div className="flex flex-col">
          {bots.map((bot) => (
            <div key={`${bot.environmentId}:${bot.id}`} className="border-line not-first:border-t">
              <Link
                {...botLink(bot.environmentId, bot.id)}
                search={{ connectors: "add" }}
                className="-mx-2 flex min-h-10 items-center gap-3.5 rounded-row px-2 text-fg! no-underline outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="xs" />
                <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                <span className="flex-none text-fg-subtle">{bot.computerName}</span>
                <ChevronRight aria-hidden="true" className="size-3.25 flex-none text-fg-subtle" />
              </Link>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
