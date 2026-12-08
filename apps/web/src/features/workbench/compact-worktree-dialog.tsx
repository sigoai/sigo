import type { WorktreeCatalog, WorktreeChoice, WorktreeIntent } from "@sigo/environment/contract";
import type { WorktreeReceipt } from "@sigo/layout/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "../../ui/index.ts";
import {
  checkoutVisitOrder,
  enterWorktree,
  rememberedWorktreeTab,
  rememberWorktreeVisit,
  worktreeCatalogQuery,
  worktreeEntryProblem,
  type CompactWorktreeProject,
} from "./compact-worktree.ts";
import { keepCloseFocus } from "./focus-return.ts";
import { layoutQuery, mergeLayoutView, type LayoutView } from "./layout-api.ts";
import { isComposingKey } from "./shortcuts.ts";

export type WorktreeDialogMode = "new" | "open";

type Catalog = Extract<WorktreeCatalog, { kind: "repository" }>;

function branchHint(intent: WorktreeIntent, catalog: Catalog) {
  switch (intent.kind) {
    case "invalid":
      return "Enter a valid Git branch name.";
    case "conflict":
      return "The target directory already exists.";
    case "open":
      return "Enter opens the existing checkout.";
    case "existing-branch":
      return "Enter checks out the existing local branch and opens its Project.";
    case "new-branch": {
      const checkout = catalog.checkouts.find(({ path }) => path === catalog.source.checkout);
      const ref = checkout?.branch ?? checkout?.head;
      return ref
        ? `Enter creates the branch from this checkout's HEAD (${ref}) and opens its Project.`
        : "Enter creates the branch from this checkout's HEAD and opens its Project.";
    }
  }
}

function checkoutName(path: string) {
  return path.split("/").at(-1) || path;
}

export function CompactWorktreeDialog({
  mode,
  project,
  onClose,
  onEntered,
}: {
  mode: WorktreeDialogMode;
  project: CompactWorktreeProject;
  onClose: () => void;
  onEntered: (receipt: WorktreeReceipt) => void;
}) {
  const filtering = mode === "open";
  const [value, setValue] = useState("");
  const [highlightedPath, highlight] = useState<string>();
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const ids = { field: useId(), results: useId(), hint: useId(), selected: useId() };

  const cache = useQueryClient();
  const listing = useQuery(worktreeCatalogQuery(project, true));
  const catalog = listing.data?.kind === "repository" ? listing.data : undefined;
  const entry = useMutation({
    networkMode: "always",
    mutationFn: ({ source, choice }: { source: Catalog["source"]; choice: WorktreeChoice }) =>
      enterWorktree(project, source, choice),
    onSuccess(receipt) {
      const { spaceId, checkout, snapshot } = receipt;
      const scope = {
        environmentId: project.client.target.environmentId,
        coreId: project.coreId,
        spaceId,
      };
      const tabs = snapshot.value?.spaces.find(({ id }) => id === spaceId)?.tabs;
      const remembered = rememberedWorktreeTab(scope);
      const tab = tabs?.find(({ id }) => id === remembered) ?? tabs?.[0];
      rememberWorktreeVisit(scope, tab?.id, checkout);
      const { queryKey } = layoutQuery(project.client, project.coreId);
      cache.setQueryData<LayoutView>(queryKey, (before) => mergeLayoutView(before, snapshot));
      void cache.invalidateQueries({ queryKey });
      onEntered(receipt);
    },
    async onError(failure) {
      setError(await worktreeEntryProblem(failure));
      // The checkout may now exist even though its shell could not start.
      if (filtering) void listing.refetch();
      else void preview.refetch();
    },
    onSettled() {
      submitting.current = false;
    },
  });
  const pending = entry.isPending;
  const branch = filtering ? "" : value.trim();
  const preview = useQuery(
    worktreeCatalogQuery(
      { ...project, source: catalog?.source },
      Boolean(catalog && branch),
      branch || undefined,
    ),
  );
  const intent = branch && preview.data?.kind === "repository" ? preview.data.intent : undefined;
  const creates = !filtering && intent?.kind !== "open";
  const action = creates ? "Create worktree" : "Open worktree";
  const search = value.trim().toLowerCase();
  const checkout = catalog?.source.checkout;
  const visits = checkoutVisitOrder(project);
  const matches = filtering
    ? (catalog?.checkouts ?? [])
        .filter(({ path, branch, head }) =>
          [path, branch ?? head ?? ""].some((entry) => entry.toLowerCase().includes(search)),
        )
        .toSorted((left, right) => {
          if (left.path === checkout) return -1;
          if (right.path === checkout) return 1;
          return (
            (visits.get(right.path) ?? 0) - (visits.get(left.path) ?? 0) ||
            (left.path < right.path ? -1 : Number(left.path > right.path))
          );
        })
    : [];
  const highlighted = matches.find(({ path }) => path === highlightedPath) ?? matches[0];
  const branchPlan =
    intent?.kind === "new-branch" || intent?.kind === "existing-branch" || intent?.kind === "open"
      ? intent
      : undefined;
  const canSubmit =
    !!catalog && !pending && (filtering ? !!highlighted : !preview.isFetching && !!branchPlan);

  function choose(choice: WorktreeChoice) {
    if (!catalog || submitting.current) return;
    submitting.current = true;
    setError("");
    entry.mutate({ source: catalog.source, choice });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    if (filtering && highlighted) choose({ kind: "open", path: highlighted.path });
    if (!filtering && branchPlan) choose({ kind: "branch", branch, expected: branchPlan });
  }

  function move(event: KeyboardEvent<HTMLInputElement>) {
    if (isComposingKey(event.nativeEvent)) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (!filtering || !highlighted || pending) return;
    const offset = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!offset) return;
    event.preventDefault();
    const index = matches.indexOf(highlighted) + offset;
    const next = matches.at((index + matches.length) % matches.length);
    if (!next) return;
    highlight(next.path);
    requestAnimationFrame(() => {
      document.getElementById(ids.selected)?.scrollIntoView({ block: "nearest" });
    });
  }

  const enters = highlighted?.project
    ? `Enter opens ${highlighted.project.name} in its last available Tab.`
    : highlighted &&
      `Enter opens a Project and its first shell in ${checkoutName(highlighted.path)}.`;
  const hint = filtering
    ? (enters ?? "No matching checkouts.")
    : intent && catalog
      ? branchHint(intent, catalog)
      : branch
        ? preview.isError
          ? "Could not verify this branch."
          : "Checking the branch..."
        : "Enter a branch name to preview the checkout.";

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        anchor="top"
        size="lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        onCloseAutoFocus={keepCloseFocus}
      >
        <form className="m-0 flex w-full max-w-none flex-col gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{filtering ? "Open worktree" : "New worktree"}</DialogTitle>
            <DialogDescription>
              {project.project} on {project.computer}
              {checkout && <code className="block text-xs wrap-anywhere">{checkout}</code>}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <label className="text-body-sm font-medium" htmlFor={ids.field}>
              {filtering ? "Filter worktrees" : "Branch name"}
            </label>
            <Input
              ref={input}
              id={ids.field}
              autoComplete="off"
              spellCheck={false}
              maxLength={filtering ? undefined : 255}
              placeholder={filtering ? "Branch, directory or path" : "e.g. feature/worktree-menu"}
              value={value}
              readOnly={pending}
              aria-describedby={ids.hint}
              {...(filtering && {
                role: "combobox",
                "aria-expanded": Boolean(catalog),
                "aria-autocomplete": "list",
                "aria-controls": catalog && ids.results,
                "aria-activedescendant": highlighted && ids.selected,
              })}
              onChange={(event) => {
                setValue(event.currentTarget.value);
                highlight(undefined);
                setError("");
              }}
              onKeyDown={move}
            />
          </div>
          {catalog && filtering && (
            <div
              id={ids.results}
              role="listbox"
              aria-label="Checkouts"
              className="flex max-h-64 flex-col gap-1 overflow-y-auto overscroll-contain"
            >
              {matches.map((entry) => (
                <div
                  key={entry.path}
                  id={entry === highlighted ? ids.selected : undefined}
                  role="option"
                  aria-selected={entry === highlighted}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (pending) return;
                    highlight(entry.path);
                    choose({ kind: "open", path: entry.path });
                  }}
                  className="cursor-pointer rounded-inner border border-line px-3 py-2 aria-selected:border-line-focus aria-selected:bg-fill-hover"
                >
                  <div className="flex flex-wrap items-center gap-2 text-body-sm">
                    <strong>{entry.branch ?? entry.head ?? checkoutName(entry.path)}</strong>
                    <span className="text-fg-muted">{checkoutName(entry.path)}</span>
                    {entry.path === checkout && <Badge variant="outline">Current</Badge>}
                    {entry.path === catalog.main && <Badge variant="outline">Main checkout</Badge>}
                    {entry.project && <Badge variant="outline">Project open</Badge>}
                  </div>
                  <code className="block text-xs wrap-anywhere text-fg-subtle">{entry.path}</code>
                </div>
              ))}
            </div>
          )}
          <div id={ids.hint} role="status" className="text-body-sm text-fg-muted">
            {pending
              ? creates
                ? "Creating checkout..."
                : "Opening checkout..."
              : listing.isError
                ? "Could not read this Project's Git repository."
                : listing.isPending
                  ? "Checking Git repository..."
                  : listing.data?.kind === "not-git"
                    ? "This Project is outside a Git repository."
                    : hint}
            {!filtering && intent && "path" in intent && (
              <code className="block text-xs wrap-anywhere">{intent.path}</code>
            )}
          </div>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter className="sm:[&>button]:flex-none sm:[&>button]:px-4">
            <span className="mr-auto self-center text-caption text-fg-subtle">
              {filtering ? "Up and down to move, Esc to close" : "Esc Close"}
            </span>
            {(listing.isError || (branch && preview.isError)) && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  if (listing.isError) void listing.refetch();
                  else void preview.refetch();
                }}
              >
                Retry
              </Button>
            )}
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="accent" disabled={!canSubmit}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
