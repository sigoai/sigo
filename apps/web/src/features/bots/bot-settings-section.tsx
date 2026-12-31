import { ChevronRight, ChevronsUpDown } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  StatusDot,
} from "../../ui/index.ts";

// The one shape of a page of rows in Bot home (DeskBotMaterials board): sections, each with a name and what adds to
// it, then plain rows. There are no boxes inside the card.

/** A row: 40px, 44px in Settings, or 52px with a second line (`.bot-home-row`). */
export const BOT_SETTINGS_ROW_CLASS =
  "bot-home-row flex w-full items-center gap-2.5 rounded-row px-2 py-1 text-left text-body text-fg";

/** A whole row that is one button. */
export const BOT_SETTINGS_ROW_BUTTON_CLASS = cn(
  BOT_SETTINGS_ROW_CLASS,
  "cursor-pointer border-0 bg-transparent transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset disabled:cursor-default disabled:text-fg-disabled disabled:hover:bg-transparent",
);

/** Fields that open under a row, in line with its name. */
export const BOT_SETTINGS_ROW_DETAILS_CLASS = "flex flex-col gap-2 px-2 pt-1 pb-3";

/** Quiet text action at the end of a section head (`Add…`) or of a row (`Move…`). */
export const BOT_SETTINGS_TEXT_ACTION_CLASS =
  "-mr-2 inline-flex h-row-dense flex-none cursor-pointer items-center rounded-row border-0 bg-transparent px-2 text-body whitespace-nowrap text-fg-muted no-underline transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50";

/** The action that a row waits for (`Connect`, `Review`): a small filled capsule. */
export const BOT_SETTINGS_PILL_ACTION_CLASS =
  "inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-regular px-3 text-label font-medium whitespace-nowrap text-fg no-underline transition-colors outline-none hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50";

/** The one action that fixes a row that is not ready (`Sign in`, `Install guide`, `Replace key`). */
export const BOT_SETTINGS_FIX_ACTION_CLASS = cn(
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  "text-accent underline underline-offset-2 hover:text-accent",
);

/** The value of a row that opens a menu: the value, then an up-down chevron. */
export const BOT_SETTINGS_VALUE_MENU_CLASS =
  "-mr-1.5 inline-flex h-7 max-w-3/5 min-w-0 flex-none cursor-pointer items-center gap-1.5 rounded-row border-0 bg-transparent px-1.5 text-body whitespace-nowrap text-fg-subtle transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled disabled:hover:bg-transparent";

/** Text input, select or textarea in a Bot settings form. */
export const BOT_SETTINGS_INPUT_CLASS =
  "h-7.5 w-full min-w-0 rounded-row border-0 bg-fill-faint px-2.5 text-body text-fg ring-1 ring-line-well outline-none ring-inset placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50";

/** Visible label above a Bot settings form field; placeholders never stand in for labels. */
export const BOT_SETTINGS_FIELD_LABEL_CLASS = "text-label font-medium text-fg-muted";

/** Name and optional second line of a row. */
export function BotSettingsRowText({
  title,
  sub,
  tone = "quiet",
  strong = false,
  soft = false,
}: {
  readonly title: ReactNode;
  readonly sub?: ReactNode;
  /** `loud` is for what needs the person. */
  readonly tone?: "quiet" | "loud" | "danger" | undefined;
  /** It waits for the person. */
  readonly strong?: boolean | undefined;
  /** It is over, or it is not a thing but a way to more of them. */
  readonly soft?: boolean | undefined;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span
        className={cn(
          "truncate text-body",
          soft ? "text-fg-muted" : "text-fg",
          strong && "font-medium",
        )}
      >
        {title}
      </span>
      {sub !== undefined && (
        <span
          data-slot="bot-row-sub"
          className={cn(
            "min-w-0 text-label",
            typeof sub === "string" ? "truncate" : "flex items-center gap-1.25",
            { quiet: "text-fg-muted", loud: "text-fg", danger: "text-danger" }[tone],
          )}
        >
          {sub}
        </span>
      )}
    </span>
  );
}

/** One section of a page of rows. */
export function BotSettingsSection({
  label,
  quiet = false,
  lined = false,
  description,
  action,
  className,
  children,
  ...props
}: Omit<ComponentProps<"section">, "aria-label"> & {
  readonly label: string;
  /** The rows speak for themselves: the name is only read out. */
  readonly quiet?: boolean;
  /** A thin line between the rows, where they are not things of one kind. */
  readonly lined?: boolean;
  /** Said only when something needs explaining, such as a missing model. */
  readonly description?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <section aria-label={label} className={cn("flex flex-col", className)} {...props}>
      {!quiet && (
        <div className="flex min-h-7 items-center justify-between gap-2 px-2">
          <h3 className="m-0 text-label font-medium text-fg-muted">{label}</h3>
          {action}
        </div>
      )}
      {description !== undefined && (
        <p className="m-0 px-2 pb-1 text-label text-fg-subtle">{description}</p>
      )}
      {lined ? <div className="bot-home-lined flex flex-col">{children}</div> : children}
    </section>
  );
}

/** What a section says while it has no rows. */
export function BotSettingsNote({ children }: { readonly children: ReactNode }) {
  return <p className="m-0 px-2 py-0.5 text-body text-fg-subtle">{children}</p>;
}

/** The row that opens the rest of a list. */
export function ShowAllRow({
  count,
  slot,
  onShow,
}: {
  readonly count: number;
  readonly slot: string;
  readonly onShow: () => void;
}) {
  return (
    <button
      type="button"
      data-slot={slot}
      onClick={onShow}
      className={BOT_SETTINGS_ROW_BUTTON_CLASS}
    >
      <BotSettingsRowText title={`Show all ${count}`} soft />
      <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
    </button>
  );
}

const VALUE = "min-w-0 flex-none truncate text-body text-fg-subtle max-w-3/5";

/** A setting whose value leads to its page. */
export function BotSettingsPageRow({
  title,
  value,
  sub,
  soft,
  marker,
  waits = false,
  onOpen,
  ...props
}: Omit<ComponentProps<"button">, "title" | "value" | "onClick" | "children"> & {
  readonly title: string;
  readonly value?: ReactNode;
  readonly sub?: string | undefined;
  readonly soft?: boolean | undefined;
  readonly marker?: ReactNode;
  /** Something behind it needs the person, and `sub` says what: a dot stands at the end in place of the chevron. */
  readonly waits?: boolean | undefined;
  readonly onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} className={BOT_SETTINGS_ROW_BUTTON_CLASS} {...props}>
      <BotSettingsRowText title={title} sub={sub} soft={soft} tone={waits ? "loud" : "quiet"} />
      {marker}
      {value !== undefined && <span className={VALUE}>{value}</span>}
      {waits ? (
        <NeedsYou />
      ) : (
        <ChevronRight aria-hidden="true" className="-ml-1 size-3 flex-none text-fg-subtle" />
      )}
    </button>
  );
}

/** The dot of what waits for the person. */
export function NeedsYou() {
  return (
    <>
      <StatusDot status="attention" variant="dot" className="size-1.75 flex-none" />
      <span className="sr-only">Needs you</span>
    </>
  );
}

/** A setting that is changed right here: the row opens a menu, and a choice counts at once. */
export function BotSettingsMenuRow({
  title,
  value,
  problem,
  fix,
  disabled,
  slot,
  children,
}: {
  readonly title: string;
  readonly value: string;
  /** Why it does not work now; it stands under the name in place of the value. */
  readonly problem?: string | undefined;
  /** The button that helps with the problem. */
  readonly fix?: ReactNode;
  readonly disabled?: boolean | undefined;
  readonly slot: string;
  readonly children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <div className="relative flex items-center">
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-slot={slot}
            aria-label={`${title}: ${problem ?? value}`}
            disabled={disabled}
            className={cn(
              BOT_SETTINGS_ROW_BUTTON_CLASS,
              "data-[state=open]:bg-fill-hover",
              fix !== undefined && "pr-32",
            )}
          >
            <BotSettingsRowText title={title} sub={problem} tone="danger" />
            {problem === undefined && (
              <>
                <span className={VALUE}>{value}</span>
                <ChevronsUpDown
                  aria-hidden="true"
                  className="-ml-1 size-3 flex-none text-fg-subtle"
                />
              </>
            )}
          </button>
        </DropdownMenuTrigger>
        {fix !== undefined && <span className="absolute right-2 flex">{fix}</span>}
      </div>
      <DropdownMenuContent align="end" className="min-w-72">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A choice in the menu of a row, with a quiet word about it at the end. */
export function BotSettingsChoice({
  name,
  note,
}: {
  readonly name: string;
  readonly note?: string | undefined;
}) {
  return (
    <>
      <span className="min-w-0 truncate">{name}</span>
      {note !== undefined && (
        <span className="ml-auto flex-none pl-4 text-label text-fg-subtle">{note}</span>
      )}
    </>
  );
}
