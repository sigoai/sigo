import type { NewWorktree } from "@sigo/layout/contract";
import { HTTPError } from "ky";
import { GitBranch } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../ui/index.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { ComputerSpace } from "./computer-spaces.ts";
import { firstPaneOfSpace, useCreateSpace } from "./create-space.ts";
import { keepCloseFocus } from "./focus-return.ts";
import type { LayoutView } from "./layout-api.ts";
import { createFailure, parseWorktreeDraft, type WorktreeDraft } from "./new-terminal.ts";
import { NewWorktreeFields } from "./new-worktree-fields.tsx";
import { useOpenScene } from "./use-open-scene.ts";
import {
  gestureCreation,
  worktreeBase,
  worktreeChoices,
  type CreationGesture,
} from "./worktree-entry.ts";

// Worktree entry (SIGO-199): dialog opened from the sidebar computer group header, listing checkouts in the current Space's actual repository.
// Checkouts with an existing Space open that Space and its original terminal directly without spawning a shell; checkouts without one create a new Space in one step in that directory.
// Creating a new Worktree reuses Environment's existing addWorktree path: create the Worktree first, then create a Space in its directory; retries after failure reuse the same Worktree.

export function WorktreeDialog({
  computer,
  client,
  spaces,
  space,
  layout,
  pending,
  onClose,
  onEntered,
}: {
  /** Computer display name, used only in descriptive copy. */
  computer: string;
  client: EnvironmentClient;
  /** Space rows for this Computer grouped by checkout; used to recognize which checkout already has a Space. */
  spaces: readonly ComputerSpace[];
  /** Current Space; its repository determines which checkouts are listed. */
  space: ComputerSpace;
  /** Layout for the current Space's core; focuses its first terminal when opening an existing Space. */
  layout: LayoutView | undefined;
  /** Location of this Space cannot be determined yet (terminal exited and folder is unavailable): reason is not "not in a Git repository". */
  pending: boolean;
  /** Esc, Cancel, or outside click: opener returns focus to the group header's Worktree button. */
  onClose: () => void;
  /** Entered an existing or new Space: focus follows the new page instead of returning to the opener. */
  onEntered: () => void;
}) {
  const openScene = useOpenScene();
  const environmentId = client.target.environmentId;
  const { coreId } = space;
  const repository = space.repository;
  const choices = worktreeChoices(repository, spaces, coreId);
  const base = worktreeBase(repository, choices);
  const createSpace = useCreateSpace();
  const [draft, setDraft] = useState<WorktreeDraft>();
  const [problem, setProblem] = useState("");
  // Retries of the same gesture reuse the same id: Environment deduplicates by id so a second Space or duplicate initial terminal is not created;
  // changing checkout or Worktree name/branch issues a new id so switching checkouts after a lost response does not navigate back to the old Space (review K5).
  const pendingGesture = useRef<CreationGesture | undefined>(undefined);
  const creating = useRef(false);
  const ids = { repository: useId() };

  function enter(created: {
    coreId: string;
    spaceId: string;
    tabId: string | undefined;
    paneId: string | undefined;
  }) {
    onEntered();
    openScene({
      kind: "workbench",
      environmentId,
      coreId: created.coreId,
      spaceId: created.spaceId,
      ...(created.tabId && { tabId: created.tabId }),
      ...(created.paneId && { paneId: created.paneId }),
    });
  }

  function chooseExisting(choice: (typeof choices)[number]) {
    if (creating.current) return;
    if (choice.space) {
      // Existing Space: enter the existing Tab and terminal in the layout without spawning a shell.
      const target = firstPaneOfSpace(layout ?? { version: 0, value: null }, choice.space.spaceId);
      enter({ coreId: choice.space.coreId, spaceId: choice.space.spaceId, ...target });
      return;
    }
    // Omit folder: Environment verifies via worktree that this checkout still exists and rejects deleted directories instead of falling back to home (review K2).
    create({ worktree: choice.path }, "Could not create Space. Please try again.");
  }

  function create(
    request: { cwd?: string; worktree?: string; newWorktree?: NewWorktree },
    failure: string,
  ) {
    if (creating.current) return;
    creating.current = true;
    const gesture = gestureCreation(pendingGesture.current, {
      path: request.worktree ?? request.cwd ?? "",
      ...(request.newWorktree && {
        name: request.newWorktree.name,
        branch: request.newWorktree.branch,
      }),
    });
    pendingGesture.current = gesture;
    setProblem("");
    createSpace.mutate(
      {
        client,
        environmentId,
        coreId,
        id: gesture.id,
        cwd: request.cwd,
        ...(request.worktree && { worktree: request.worktree }),
        ...(request.newWorktree && { newWorktree: request.newWorktree }),
      },
      {
        onSuccess: (created) => {
          pendingGesture.current = undefined;
          setDraft(undefined);
          enter(created);
        },
        onError: async (error) => {
          setProblem(await failureProblem(error, failure));
        },
        onSettled: () => {
          creating.current = false;
        },
      },
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!base || !draft || createSpace.isPending) return;
    const parsed = parseWorktreeDraft(draft);
    if ("problem" in parsed) return setProblem(parsed.problem);
    // If the Worktree was created but terminal startup failed, retries start from the same base checkout and names: Environment recognizes the existing Worktree and reuses it.
    create(
      { cwd: base.path, worktree: base.path, newWorktree: parsed.newWorktree },
      "Could not create worktree Space. Please try again.",
    );
  }

  const baseTarget =
    base && space.repository
      ? {
          key: "worktree-base",
          environmentId,
          computer,
          coreId,
          spaceId: space.spaceId,
          spaceName: space.name,
          worktree: base.path,
          worktreeName: base.name,
          branch: base.branch || undefined,
        }
      : undefined;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="lg"
        anchor="top"
        // Hand focus to the entered Space's terminal (or keep it inside the dialog on failure) instead of letting Radix return it to the unmounted trigger button.
        onCloseAutoFocus={keepCloseFocus}
      >
        <form style={{ display: "block", maxWidth: "none", margin: 0 }} onSubmit={submit}>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <DialogTitle className="text-title font-semibold">Worktrees</DialogTitle>
              <DialogDescription className="text-body-sm text-fg-subtle">
                Checkouts in the current Space&apos;s repository: open an existing Space or create a
                new Space in that checkout.
              </DialogDescription>
            </div>

            {!repository || !base ? (
              <p data-slot="worktree-no-repository" className="m-0 text-body-sm text-fg-subtle">
                {pending
                  ? `Could not confirm the repository for ${space.name} yet. Try again shortly.`
                  : `${space.name} is not in a Git repository. Open worktrees from a Space inside a repository.`}
              </p>
            ) : (
              <>
                <div className="flex flex-col gap-1.5">
                  <span id={ids.repository} className="text-body-sm font-medium text-fg-muted">
                    {choices[0]?.name ?? base.name} checkouts
                  </span>
                  <div
                    role="group"
                    aria-labelledby={ids.repository}
                    className="flex max-h-72 flex-col gap-1 overflow-y-auto overscroll-contain pr-1"
                  >
                    {choices.map((choice) => (
                      <button
                        key={choice.path}
                        type="button"
                        data-slot="worktree-choice"
                        data-worktree-path={choice.path}
                        data-opened={choice.space ? "true" : undefined}
                        disabled={createSpace.isPending}
                        onClick={() => chooseExisting(choice)}
                        className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-card border border-line-input bg-surface-card px-2.5 py-2 text-left text-fg hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-60"
                      >
                        <GitBranch
                          aria-hidden="true"
                          className="size-3.5 flex-none text-fg-subtle"
                        />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex min-w-0 items-baseline gap-1.5">
                            <span className="truncate font-medium">{choice.name}</span>
                            {choice.main && (
                              <span className="flex-none text-caption text-fg-subtle">
                                Main checkout
                              </span>
                            )}
                            {choice.branch && (
                              <span
                                data-slot="worktree-branch"
                                className="min-w-0 truncate text-caption text-fg-subtle"
                              >
                                {choice.branch}
                              </span>
                            )}
                          </span>
                          <span className="truncate font-mono text-caption text-fg-subtle">
                            {choice.path}
                          </span>
                        </span>
                        {choice.space && (
                          <Badge
                            data-slot="worktree-opened"
                            variant="outline"
                            className="flex-none"
                          >
                            Open · {choice.space.name}
                          </Badge>
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                {draft === undefined ? (
                  <Button
                    type="button"
                    variant="link"
                    size="small"
                    className="self-start"
                    onClick={() => {
                      setProblem("");
                      setDraft({ name: "", branch: "" });
                    }}
                  >
                    New worktree
                  </Button>
                ) : (
                  <div className="flex flex-col gap-2">
                    <NewWorktreeFields
                      target={baseTarget}
                      draft={draft}
                      onDraft={(next) => {
                        setProblem("");
                        setDraft(next);
                      }}
                    />
                    <p className="m-0 text-label text-fg-subtle">
                      Creates a new Space and opens its first terminal in this worktree.
                    </p>
                  </div>
                )}
              </>
            )}

            {problem && (
              <Alert variant="destructive">
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-4">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            {draft !== undefined && (
              <Button
                type="submit"
                variant="primary"
                disabled={!base || createSpace.isPending}
                loading={createSpace.isPending}
              >
                Create and open
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** User-facing message when Environment rejects a request; startup failures without a stable error code also use the caller's retryable fallback. */
async function failureProblem(error: unknown, fallback: string): Promise<string> {
  if (error instanceof HTTPError) {
    const body: unknown = await error.response
      .clone()
      .json()
      .catch(() => undefined);
    const code = typeof body === "object" && body && "error" in body ? body.error : undefined;
    const known = createFailure(code);
    if (known) return known;
  }
  return fallback;
}
