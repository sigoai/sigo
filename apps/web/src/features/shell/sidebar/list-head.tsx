import { Plus } from "lucide-react";
import type { ReactNode } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../../../ui/index.ts";
import { headButtonClass } from "./sidebar-row.ts";

/** The name of a list, the button that adds to it, and what a right-click on the name offers. */
export function ListHead({
  id,
  title,
  count,
  action,
  menu,
}: {
  id: string;
  title: string;
  count?: number | undefined;
  action?: ReactNode;
  menu?: ReactNode;
}) {
  const head = (
    <div className="mb-0.5 flex h-6.5 flex-none items-center rounded-row pr-1 pl-2.25 text-label font-semibold text-fg-muted data-[state=open]:bg-fill-hover">
      <h2 id={id} className="m-0 flex min-w-0 flex-1 gap-1.5 text-label font-semibold">
        {title}
        {count !== undefined && (
          <span className="font-normal text-fg-subtle tabular-nums">{count}</span>
        )}
      </h2>
      {action}
    </div>
  );
  if (!menu) return head;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{head}</ContextMenuTrigger>
      <ContextMenuContent>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

export function AddButton({ label, onAdd }: { label: string; onAdd: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onAdd}
      className={headButtonClass}
    >
      <Plus aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** What an empty list is for (decision 0186). */
export function ListSays({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 px-2.25 pt-0.5 pb-1 text-label text-pretty text-fg-subtle">{children}</p>
  );
}
