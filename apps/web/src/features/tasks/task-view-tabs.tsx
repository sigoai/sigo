import { ChevronDown, Lock, Plus } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import {
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverAnchor,
} from "../../ui/index.ts";
import { fitTaskViewTabs } from "./fit-task-view-tabs.ts";
import type { TaskViewActions } from "./task-view-actions.ts";
import { TaskViewForm, type TaskViewFormTarget } from "./task-view-form.tsx";
import type { OpenTaskView, TaskViewTab } from "./use-task-view.ts";

const TAB_CLASS =
  "inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-transparent px-3 text-label whitespace-nowrap text-inherit outline-none focus-visible:ring-2 focus-visible:ring-line-focus";
const QUIET_CLASS = "text-fg-muted hover:bg-fill-hover hover:text-fg";
const SMALL_BUTTON_CLASS =
  "grid cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 outline-none focus-visible:ring-2 focus-visible:ring-line-focus";
/** Space between two tabs, as `gap-0.5` draws it. */
const GAP = 2;

interface TaskViewTabsProps {
  readonly view: OpenTaskView;
  /** Absent for someone who may look at Views but not change them. */
  readonly actions: TaskViewActions | undefined;
  readonly workspaceName: string;
  readonly currentAccountId: string | null;
  readonly form: TaskViewFormTarget | null;
  readonly onFormChange: (form: TaskViewFormTarget | null) => void;
}

/** Says in words what the lock and the number show. */
function viewLabel({ name, saved, newCount }: TaskViewTab): string {
  if (newCount) return `${name}, ${String(newCount)} new`;
  return saved?.visibility === "private" ? `${name}, only you` : name;
}

function NewCount({ count }: { readonly count: number | undefined }) {
  if (!count) return null;
  return <span className="font-normal text-fg-subtle tabular-nums">{count}</span>;
}

function TabName({ tab }: { readonly tab: TaskViewTab }) {
  return (
    <>
      {tab.saved?.visibility === "private" && (
        <Lock aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
      )}
      <span className="max-w-48 truncate">{tab.name}</span>
      <NewCount count={tab.newCount} />
    </>
  );
}

function newCountOf(tabs: readonly TaskViewTab[]): number | undefined {
  return tabs.find((tab) => tab.newCount)?.newCount;
}

/** The Views of a Workspace as tabs. What does not fit is behind `More`; the open one always has its tab. */
export function TaskViewTabs(props: TaskViewTabsProps) {
  const { view, actions, form, onFormChange, workspaceName, currentAccountId } = props;
  const { tabs, open } = view;
  const row = useRef<HTMLElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [shownIds, setShownIds] = useState<readonly string[]>();
  const layoutKey = JSON.stringify([
    open.id,
    tabs.map(({ id, name, saved, newCount }) => [id, name, saved?.visibility, newCount]),
  ]);

  // Tab widths depend on the font and the names, so the browser measures them in a hidden copy.
  useLayoutEffect(() => {
    const rowElement = row.current;
    const copy = measure.current;
    if (!rowElement || !copy) return;
    const fit = () => {
      // Without a layout, such as in a hidden page, nothing is known about what fits.
      if (rowElement.clientWidth === 0) return;
      const widths = [...copy.children].map((child) => (child as HTMLElement).offsetWidth);
      const [more = 0, add = 0] = widths.splice(-2);
      const ids = [...copy.children].map((child) => (child as HTMLElement).dataset["view"] ?? "");
      const openIndex = ids.indexOf(copy.dataset["open"] ?? "");
      // The field of `Find in view` beside it is the one that gives way to the open tab, `More` and `+`.
      const least = (widths[openIndex] ?? 0) + more + add + 2 * GAP;
      rowElement.style.setProperty("--views-least", `${String(least)}px`);
      const shown = fitTaskViewTabs({
        widths,
        openIndex,
        available: rowElement.clientWidth - add - GAP,
        moreWidth: more,
        gap: GAP,
      });
      const next = shown.map((index) => ids[index] ?? "");
      setShownIds((current) =>
        current?.length === next.length && current.every((id, index) => id === next[index])
          ? current
          : next,
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(rowElement);
    // The names get other widths when the font arrives.
    observer.observe(copy);
    return () => observer.disconnect();
  }, [layoutKey]);

  const shown = shownIds ? tabs.filter(({ id }) => shownIds.includes(id)) : tabs;
  const hidden = shownIds ? tabs.filter(({ id }) => !shownIds.includes(id)) : [];
  // In a narrow window `Updates` can be behind `More`, which then says how much is new.
  const hiddenCount = newCountOf(hidden);
  const formProps = {
    workspaceName,
    currentAccountId,
    views: tabs.flatMap(({ saved }) => (saved ? [saved] : [])),
    onClose: () => onFormChange(null),
  };

  return (
    <nav
      ref={row}
      aria-label="Views"
      className="relative flex min-w-0 flex-1 items-center gap-0.5 @min-[40rem]:min-w-[min(var(--views-least,0rem),16rem)]"
    >
      <div
        ref={measure}
        aria-hidden="true"
        inert
        data-open={open.id}
        className="pointer-events-none invisible absolute flex"
      >
        {tabs.map((tab) => (
          <span
            key={tab.id}
            data-view={tab.id}
            className={cn(
              TAB_CLASS,
              tab.id === open.id && "font-semibold",
              tab.id === open.id && tab.saved && actions && "pr-7",
            )}
          >
            <TabName tab={tab} />
          </span>
        ))}
        <span className={TAB_CLASS}>
          More
          <NewCount count={newCountOf(tabs)} />
          <ChevronDown className="size-2.5" />
        </span>
        <span className="w-7 flex-none" />
      </div>
      {shown.map((tab) => {
        const editing = form?.kind === "edit" && form.view.id === tab.id;
        return (
          <Popover key={tab.id} open={editing} onOpenChange={(next) => !next && onFormChange(null)}>
            <PopoverAnchor asChild>
              <span className="inline-flex flex-none">
                <ViewTab {...props} tab={tab} selected={tab.id === open.id} />
              </span>
            </PopoverAnchor>
            {editing && actions && (
              <TaskViewForm
                {...formProps}
                target={form}
                onSubmit={(draft) => actions.edit(form.view, draft)}
              />
            )}
          </Popover>
        );
      })}
      {hidden.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={hiddenCount ? `More Views, ${String(hiddenCount)} new` : "More Views"}
              className={cn(TAB_CLASS, QUIET_CLASS)}
            >
              More
              <NewCount count={hiddenCount} />
              <ChevronDown aria-hidden="true" className="size-2.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="More Views" className="max-h-96 w-56">
            {hidden.map((tab) => (
              <DropdownMenuItem
                key={tab.id}
                aria-label={viewLabel(tab)}
                onSelect={() => void view.select(tab.id)}
              >
                <span className="min-w-0 flex-1 truncate">{tab.name}</span>
                <NewCount count={tab.newCount} />
                {tab.saved?.visibility === "private" && (
                  <Lock aria-hidden="true" className="size-3 text-fg-subtle" />
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {actions && (
        <Popover
          open={form?.kind === "create"}
          onOpenChange={(next) => !next && onFormChange(null)}
        >
          <PopoverAnchor asChild>
            <button
              type="button"
              aria-label="New View"
              title="New View"
              aria-haspopup="dialog"
              aria-expanded={form?.kind === "create"}
              onClick={() => onFormChange({ kind: "create" })}
              className={cn(SMALL_BUTTON_CLASS, QUIET_CLASS, "size-7 flex-none")}
            >
              <Plus aria-hidden="true" className="size-3.5" />
            </button>
          </PopoverAnchor>
          {form?.kind === "create" && (
            <TaskViewForm {...formProps} target={form} onSubmit={actions.create} />
          )}
        </Popover>
      )}
    </nav>
  );
}

function ViewTab({
  view,
  actions,
  onFormChange,
  tab,
  selected,
}: TaskViewTabsProps & { readonly tab: TaskViewTab; readonly selected: boolean }) {
  const [editRequested, setEditRequested] = useState(false);
  const { saved } = tab;
  const button = (
    <button
      type="button"
      aria-label={viewLabel(tab)}
      title={tab.name}
      aria-current={selected ? "page" : undefined}
      onClick={() => void view.select(tab.id)}
      className={cn(
        TAB_CLASS,
        selected && "font-semibold",
        selected && saved && actions && "pr-0.5",
      )}
    >
      <TabName tab={tab} />
    </button>
  );
  const pill = cn(
    "inline-flex items-center rounded-capsule",
    selected ? "bg-fill-selected text-fg" : QUIET_CLASS,
  );
  if (!saved || !actions) return <span className={pill}>{button}</span>;

  const siblings = view.tabs.filter((other) => other.saved?.visibility === saved.visibility);
  const items = [
    {
      name: "Edit View…",
      run: () => {
        if (!selected) void view.select(saved.id);
        setEditRequested(true);
      },
    },
    { name: "Copy link", run: () => void actions.copyLink(saved) },
    {
      name: "Move left",
      disabled: siblings[0]?.id === saved.id,
      run: () => actions.move(saved, "left"),
    },
    {
      name: "Move right",
      disabled: siblings.at(-1)?.id === saved.id,
      run: () => actions.move(saved, "right"),
    },
    { name: "Delete View", separated: true, run: () => void actions.remove(saved) },
  ];
  // The form opens once the menu is gone. While a menu closes it still moves the focus, and a popover
  // that loses the focus closes again.
  const openRequestedForm = (event: Event) => {
    if (!editRequested) return;
    event.preventDefault();
    setEditRequested(false);
    onFormChange({ kind: "edit", view: saved });
  };

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <span className={pill}>
          {button}
          {selected && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Actions for ${tab.name}`}
                  className={cn(
                    SMALL_BUTTON_CLASS,
                    "mr-0.75 size-5.5 text-fg-subtle hover:bg-fill-hover",
                  )}
                >
                  <ChevronDown aria-hidden="true" className="size-2.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                aria-label={`Actions for ${tab.name}`}
                onCloseAutoFocus={openRequestedForm}
              >
                {items.map(({ name, run, disabled = false, separated }) => (
                  <span key={name} className="contents">
                    {separated && <DropdownMenuSeparator />}
                    <DropdownMenuItem disabled={disabled} onSelect={run}>
                      {name}
                    </DropdownMenuItem>
                  </span>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        aria-label={`Actions for ${tab.name}`}
        onCloseAutoFocus={openRequestedForm}
      >
        {items.map(({ name, run, disabled = false, separated }) => (
          <span key={name} className="contents">
            {separated && <ContextMenuSeparator />}
            <ContextMenuItem disabled={disabled} onSelect={run}>
              {name}
            </ContextMenuItem>
          </span>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
