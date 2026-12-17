import { Button, toast } from "../../ui/index.ts";
import { Kbd } from "../../ui/kbd.tsx";
import type { ClosedEntry } from "./closed-history.ts";

// The notice after a close that kept its programs running (Design Decision 0152). Closes in a row share one notice, and its
// one action always reopens the most recent close. It never takes focus.

const NOTICE_ID = "closed-notice";
const NOTICE_MS = 8_000;
const NAME_LIMIT = 32;

type NoticeEntry = Pick<ClosedEntry, "id" | "kind" | "name" | "running">;

interface NoticeOptions {
  /** Effective key of `reopen-closed`; empty when the browser keeps the key for itself. */
  hint: string;
  onUndo: () => void;
}

let shown: readonly NoticeEntry[] = [];
let options: NoticeOptions | undefined;

export function closedName({ kind, name }: Pick<NoticeEntry, "kind" | "name">): string {
  const characters = Array.from(name);
  const short =
    characters.length > NAME_LIMIT ? `${characters.slice(0, NAME_LIMIT - 1).join("")}…` : name;
  return kind === "tab" ? `tab "${short}"` : `"${short}"`;
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

export function closedNoticeText(entries: readonly NoticeEntry[]): string {
  const [only] = entries;
  const panes = entries.filter(({ kind }) => kind === "pane").length;
  const tabs = entries.length - panes;
  const what =
    entries.length === 1 && only
      ? closedName(only)
      : [panes > 0 && count(panes, "pane"), tabs > 0 && count(tabs, "tab")]
          .filter(Boolean)
          .join(" and ");
  return `Closed ${what}${entries.some(({ running }) => running) ? ", still running" : ""}`;
}

/** Centers a bottom notice on the workbench beside the sidebar instead of on the whole window. */
export function besideSidebar(): { marginLeft: number } {
  const edge = document.querySelector(".workbench-sidebar")?.getBoundingClientRect().right ?? 0;
  // On a narrow window the sidebar covers the workbench instead of sitting beside it.
  return { marginLeft: edge > 0 && edge < window.innerWidth / 2 ? edge / 2 : 0 };
}

function render() {
  if (!options || shown.length === 0) {
    toast.dismiss(NOTICE_ID);
    return;
  }
  const { hint, onUndo } = options;
  const reset = () => {
    shown = [];
  };
  toast(
    <>
      <span className="min-w-0 truncate">{closedNoticeText(shown)}</span>
      <Button variant="secondary" size="small" className="shrink-0" onClick={onUndo}>
        Undo
        {hint && <Kbd variant="plain">{hint}</Kbd>}
      </Button>
    </>,
    {
      id: NOTICE_ID,
      duration: NOTICE_MS,
      position: "bottom-center",
      style: besideSidebar(),
      // One line, as wide as its text and centered (Sonner lays out windows up to 37.5rem differently); `translate` leaves Sonner's own `transform` alone.
      className:
        "!left-1/2 max-[37.5rem]:!left-[calc(50%-var(--mobile-offset-left))] !w-max !max-w-[92vw] !py-2.5 ![translate:-50%_0] [&_[data-close-button]]:!top-2.25",
      classNames: { title: "min-w-0 !gap-3", content: "min-w-0" },
      onAutoClose: reset,
      onDismiss: reset,
    },
  );
}

export function showClosedNotice(entry: NoticeEntry, next: NoticeOptions): void {
  shown = [...shown, entry];
  options = next;
  render();
}

/** Takes a reopened (or no longer reopenable) close off the notice. */
export function settleClosedNotice(id: string): void {
  if (!shown.some((entry) => entry.id === id)) return;
  shown = shown.filter((entry) => entry.id !== id);
  render();
}
