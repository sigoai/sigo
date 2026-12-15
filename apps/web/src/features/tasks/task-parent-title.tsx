import { cn } from "../../ui/index.ts";

export function TaskParentTitle({
  parent,
  className,
}: {
  readonly parent: { readonly title: string; readonly identifier: string | null };
  readonly className?: string | undefined;
}) {
  return (
    <span
      data-slot="task-parent-title"
      title={parent.identifier ? `${parent.identifier} ${parent.title}` : parent.title}
      className={cn("truncate text-fg-subtle", className)}
    >
      {parent.title}
    </span>
  );
}
