import { CONTROL_DENIED_DOMAIN_CODE } from "@sigo/daemon-protocol";
import { applyLayoutEdit, LayoutEditRefused } from "@sigo/layout/client";
import {
  layoutIds,
  type LayoutIntent,
  type LayoutNode,
  type VersionedLayout,
  type NewWorktree,
} from "@sigo/layout/contract";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { toast } from "../../ui/index.ts";
import { type EnvironmentClient } from "../environment/environment-api.ts";
import { layoutQuery, mergeLayoutView, type LayoutView } from "./layout-api.ts";
import { useOpenScene } from "./use-open-scene.ts";

/** Only declare that the Space was not created when the environment explicitly rejects it before launch. */
export function spaceCreationFailure(
  error: unknown,
  previouslyUnknown = false,
  label = "Space",
): { message: string; uncertain: boolean } {
  if (
    !previouslyUnknown &&
    error instanceof LayoutEditRefused &&
    error.code === CONTROL_DENIED_DOMAIN_CODE
  )
    return {
      message: `${label} was not created: this computer does not allow creating terminals.`,
      uncertain: false,
    };
  return {
    message: `Could not confirm whether the ${label} was created. Check the sidebar first.`,
    uncertain: true,
  };
}

// One-step Space creation (SIGO-197, MainCards board F2/F3): sidebar group header `+` and Cmd+K "New Space" no longer prompt for a name first;
// they directly create the Space, first tab, and a login shell on this computer, enter the new Space, and focus the first terminal.
// Name is left blank to auto-name from the first terminal's checkout/folder; startup directory uses the focused terminal's actual cwd on the target computer, or falls back to home.

export interface NewSpaceRequest {
  client: EnvironmentClient;
  environmentId: string;
  coreId: string;
  /** Id preserved when triggering this gesture: timeout retries reuse the same id so the environment deduplicates it and avoids creating a second Space/terminal. */
  id: string;
  /** Actual cwd of the focused terminal on the target computer; undefined if focus is not on that core. */
  cwd: string | undefined;
  /**
   * Base checkout when creating a new worktree (worktree path in repository projection, SIGO-199). Required when `newWorktree` is set;
   * omitted when creating a Space directly in an existing checkout. Retries after worktree creation but terminal launch failure reuse the same base and name.
   */
  worktree?: string;
  /** Create a new worktree in this repository first, then create a Space in its directory (SIGO-199); name and branch are validated by the caller. */
  newWorktree?: NewWorktree;
}

/** Reuse the same id for retries of the same gesture; cleared by caller on success so the next gesture gets a fresh id. */
export function creationIdFor(previous: string | undefined): string {
  return previous ?? crypto.randomUUID();
}

export interface CreatedSpace {
  snapshot: VersionedLayout;
  environmentId: string;
  coreId: string;
  spaceId: string;
  /** First pane id (when found in the layout), used to hand DOM focus to its terminal. */
  paneId: string | undefined;
  tabId: string | undefined;
}

/**
 * Layout intent for one "+" action: blank name (auto-named), login shell in the first terminal, directory resolved by the environment.
 * For the worktree entry (SIGO-199) creating a new worktree, passes the base checkout as worktree so the environment creates the worktree before starting a shell in that directory.
 */
export function newSpaceIntent(
  id: string,
  cwd: string | undefined,
  { worktree, newWorktree }: { worktree?: string; newWorktree?: NewWorktree } = {},
): Extract<LayoutIntent, { kind: "create-terminal" }> {
  return {
    kind: "create-terminal",
    id,
    placement: { kind: "space", ...(cwd && { folder: cwd }) },
    run: { kind: "shell" },
    worktree: worktree ?? null,
    ...(newWorktree && { newWorktree }),
  };
}

/** First pane of a Space in layout: prefers the pane id computed for "+", falling back to the first pane of the first tab if another client mounted first. */
export function firstPaneInSpace(
  snapshot: VersionedLayout,
  spaceId: string,
  paneId: string,
): { paneId: string | undefined; tabId: string | undefined } {
  const space = snapshot.value?.spaces.find(({ id }) => id === spaceId);
  const tab = space?.tabs.find(({ root }) => containsPane(root, paneId)) ?? space?.tabs[0];
  if (!tab) return { paneId: undefined, tabId: undefined };
  return {
    paneId: containsPane(tab.root, paneId) ? paneId : firstPane(tab.root),
    tabId: tab.id,
  };
}

function containsPane(node: LayoutNode, paneId: string): boolean {
  if (node.id === paneId) return true;
  if (node.type !== "row" && node.type !== "column") return false;
  return (node.children ?? []).some((child) => containsPane(child, paneId));
}

/** First tab and first pane of a Space in layout: hands focus to the existing terminal when opening an existing Space via the worktree entry. */
export function firstPaneOfSpace(
  snapshot: VersionedLayout,
  spaceId: string,
): { paneId: string | undefined; tabId: string | undefined } {
  const space = snapshot.value?.spaces.find(({ id }) => id === spaceId);
  const tab = space?.tabs[0];
  if (!tab) return { paneId: undefined, tabId: undefined };
  return { paneId: firstPane(tab.root), tabId: tab.id };
}

function firstPane(node: LayoutNode): string | undefined {
  if (node.type !== "row" && node.type !== "column") return node.id;
  for (const child of node.children ?? []) {
    const found = firstPane(child);
    if (found) return found;
  }
  return undefined;
}

/**
 * Submit one terminal creation: retrying with the same id never opens a second terminal (environment deduplicates by id), retrying on CAS conflict with the latest version.
 * Writes the receipt snapshot back to the layout cache so the sidebar and other places see it immediately.
 */
export async function createSpaceInLayout(
  queryClient: QueryClient,
  { client, environmentId, coreId, id, cwd, worktree, newWorktree }: NewSpaceRequest,
): Promise<CreatedSpace> {
  const queryKey = layoutQuery(client, coreId).queryKey;
  const intent = newSpaceIntent(id, cwd, {
    ...(worktree && { worktree }),
    ...(newWorktree && { newWorktree }),
  });
  const { spaceId, paneId } = layoutIds({ id });
  const { version } = await queryClient.ensureQueryData(layoutQuery(client, coreId));
  const { snapshot } = await applyLayoutEdit(client.rpc, { coreId, version, intent });
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<LayoutView>(queryKey, (current) => mergeLayoutView(current, snapshot));
  void queryClient.invalidateQueries({ queryKey });
  const target = firstPaneInSpace(snapshot, spaceId, paneId);
  return {
    snapshot,
    environmentId,
    coreId,
    spaceId,
    paneId: target.paneId,
    tabId: target.tabId,
  };
}

/** Shared by sidebar group header `+` and Cmd+K: one in-flight creation; caller prompts to retry on failure. */
export function useCreateSpace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: NewSpaceRequest) => createSpaceInLayout(queryClient, request),
  });
}

/**
 * One-step Space creation with double-click deduplication, retry-safe gesture IDs,
 * scene opening on success, and toast error reporting on failure.
 */
export function useCreateSpaceAction() {
  const createSpace = useCreateSpace();
  const openScene = useOpenScene();
  // Deduplicate rapid clicks: mutation.isPending waits for the next render.
  const creating = useRef(false);
  // Keep the gesture ID until success or definite rejection so retries after lost responses deduplicate.
  const pendingId = useRef<string | undefined>(undefined);
  const pendingUnknown = useRef(false);

  function create(
    request: Omit<NewSpaceRequest, "id">,
    options?: {
      onCreated?: (created: CreatedSpace) => void;
      shouldOpen?: () => boolean;
      label?: string;
    },
  ): void | false {
    if (creating.current) return false;
    creating.current = true;
    pendingId.current = creationIdFor(pendingId.current);
    createSpace.mutate(
      { ...request, id: pendingId.current },
      {
        onSuccess: (created) => {
          pendingId.current = undefined;
          pendingUnknown.current = false;
          creating.current = false;
          options?.onCreated?.(created);
          if (options?.shouldOpen?.() === false) return;
          openScene({
            kind: "workbench",
            environmentId: request.environmentId,
            coreId: created.coreId,
            spaceId: created.spaceId,
            ...(created.tabId && { tabId: created.tabId }),
            ...(created.paneId && { paneId: created.paneId }),
          });
        },
        onError: (error) => {
          const failure = spaceCreationFailure(error, pendingUnknown.current, options?.label);
          pendingUnknown.current = failure.uncertain;
          if (!failure.uncertain) pendingId.current = undefined;
          toast.error(failure.message);
          creating.current = false;
        },
      },
    );
  }

  return { create, isPending: createSpace.isPending };
}
