import type { WorktreeChoice } from "@sigo/environment/contract";
import { getWorktreeCatalog, enterWorktree } from "@sigo/layout/client";
import { worktreeBranchSchema } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
} from "../../ui/index.ts";
import { computerLink } from "../environment/computer-links.ts";
import { environmentKey } from "../environment/environment-api.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";

export function WorktreeDialog({
  client,
  coreId,
  spaceId,
  spaceName,
  mode,
  onClose,
}: {
  client: EnvironmentClient;
  coreId: string;
  spaceId: string;
  spaceName: string;
  mode: "new" | "open";
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const branch = text.trim();
  const creating = mode === "new";
  const valid = worktreeBranchSchema.safeParse(branch).success;
  const query = useQuery({
    queryKey: queryKeys.environment(
      environmentKey(client.target),
      "worktree-catalog",
      coreId,
      spaceId,
      creating ? branch : "",
    ),
    queryFn: ({ signal }) =>
      getWorktreeCatalog(
        client.connectedRpc,
        { coreId, spaceId, ...(creating && valid && { branch }) },
        signal,
      ),
    retry: false,
    gcTime: 0,
  });
  const catalog = query.data?.kind === "repository" ? query.data : undefined;
  const intent = catalog?.intent;
  const choice =
    intent && intent.kind !== "invalid" && intent.kind !== "conflict"
      ? { kind: "branch" as const, branch, expected: intent }
      : undefined;
  const checkouts =
    catalog?.checkouts.filter(
      ({ branch: name, path }) =>
        path !== catalog.source.checkout &&
        (name ?? path).toLowerCase().includes(branch.toLowerCase()),
    ) ?? [];

  function enter(choice: WorktreeChoice) {
    if (!catalog || busy) return;
    setBusy(true);
    setError(undefined);
    void enterWorktree(client.connectedRpc, {
      coreId,
      spaceId,
      source: catalog.source,
      choice,
    }).then(
      (answer) => {
        onClose();
        void navigate(
          computerLink(client.target.environmentId, { core: coreId, space: answer.spaceId }),
        );
      },
      () => {
        setBusy(false);
        setError("The computer did not confirm the worktree. Check the list before trying again.");
      },
    );
  }

  return (
    <Dialog open onOpenChange={() => !busy && onClose()}>
      <DialogContent>
        <DialogTitle>{creating ? "New worktree" : "Open worktree"}</DialogTitle>
        <DialogDescription>
          {creating ? `A second copy of ${spaceName} on its own branch.` : spaceName}
        </DialogDescription>
        {query.isError ? (
          <Button onClick={() => void query.refetch()}>Could not list worktrees. Try again</Button>
        ) : query.data?.kind === "not-git" ? (
          <p>Choose a Space in a Git repository.</p>
        ) : (
          <>
            <Input
              label={creating ? "Branch" : "Search by branch"}
              disabled={busy}
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
              placeholder={creating ? "Name of the new branch" : "Search by branch"}
            />
            {query.isPending && <p role="status">Checking worktrees…</p>}
            {creating && branch && !query.isPending && !choice && (
              <p>Choose another branch name.</p>
            )}
            {!creating && catalog && checkouts.length === 0 && <p>No worktrees found.</p>}
            {!creating &&
              checkouts.map(({ path, branch, head }) => (
                <Button
                  key={path}
                  variant="secondary"
                  disabled={busy}
                  onClick={() => enter({ kind: "open", path })}
                >
                  {branch ?? head ?? path}
                </Button>
              ))}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {creating && (
            <Button loading={busy} disabled={!choice} onClick={() => choice && enter(choice)}>
              {intent?.kind === "open" ? "Open worktree" : "Create worktree"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
