export function TaskKeyHeader({
  workspaceName,
  taskKey,
  onCloseTask,
  ancestor,
}: {
  readonly workspaceName: string;
  readonly taskKey: string;
  readonly onCloseTask: () => void;
  readonly ancestor?: { readonly title: string; readonly onOpen: () => void } | undefined;
}) {
  return (
    <header data-slot="task-header" className="flex h-11 flex-none items-center gap-2 pr-3 pl-4">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-body text-fg-subtle">
        <button
          type="button"
          onClick={onCloseTask}
          className="cursor-pointer rounded-inner border-0 bg-transparent px-1 py-0.5 text-body text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {workspaceName}
        </button>
        {ancestor && (
          <>
            <span aria-hidden="true">/</span>
            <button
              type="button"
              onClick={ancestor.onOpen}
              className="min-w-0 cursor-pointer truncate rounded-inner border-0 bg-transparent px-1 py-0.5 text-body text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              {ancestor.title}
            </button>
          </>
        )}
        <span aria-hidden="true">/</span>
        <span aria-current="page" className="text-fg-muted tabular-nums">
          {taskKey}
        </span>
      </nav>
    </header>
  );
}
