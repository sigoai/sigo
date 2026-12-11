import {
  WORKSPACE_ERROR_CODES,
  type WorkspaceCollaborator,
  type WorkspaceInvitation,
  type WorkspaceInviteRole,
  type WorkspaceMember,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  workspacesQueryKeys,
  useCheckInvitations,
  useCreateInvitations,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ClipboardEvent, type KeyboardEvent } from "react";

import { toast } from "../../ui/index.ts";
import {
  appendEmailChips,
  applyQuotaToEmailChips,
  classifyEmailChip,
  isSendableEmailChip,
  type EmailChip,
} from "./workspace-invitations.ts";
import type { WorkspaceShareInviteRowProps } from "./workspace-share-invite-row.tsx";
import { filterCollaboratorSuggestions } from "./workspace-share.ts";

// Manages the Share popover's invite draft state (board DeskWorkspaceShare, decision 0105, SIGO-587):
// email chips, collaborator suggestions keyboard navigation, optimistic pending rows, and per-row Retry on failure.

export interface OptimisticShareInvite {
  readonly email: string;
  readonly role: WorkspaceInviteRole;
}

export interface FailedShareInvite {
  readonly email: string;
  readonly role: WorkspaceInviteRole;
  readonly message: string;
}

interface InviteDraftState {
  readonly chips: readonly EmailChip[];
  readonly draft: string;
  readonly role: WorkspaceInviteRole;
  readonly suggestionsOpen: boolean;
  readonly activeSuggestionIndex: number;
  readonly submitError: string | undefined;
}

const INITIAL_DRAFT: InviteDraftState = {
  chips: [],
  draft: "",
  role: "member",
  suggestionsOpen: false,
  activeSuggestionIndex: 0,
  submitError: undefined,
};

function inviteRequestErrorMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.memberLimitReached:
      return "This Workspace has reached its limit of 200 people.";
    case WORKSPACE_ERROR_CODES.ownerOnly:
      return "Only the Workspace Owner can invite people right now.";
    case WORKSPACE_ERROR_CODES.guestReadOnly:
      return "Guests can view, comment, and review, but can't invite people.";
    default:
      return "Could not send invitations. Try again.";
  }
}

export function useWorkspaceShareDraft({
  api,
  workspaceId,
  members,
  collaborators,
}: {
  readonly api: WorkspacesApi;
  readonly workspaceId: string;
  readonly members: readonly WorkspaceMember[];
  readonly collaborators: readonly WorkspaceCollaborator[];
}) {
  const queryClient = useQueryClient();
  const createInvitations = useCreateInvitations(api);
  const checkInvitations = useCheckInvitations(api);
  const [form, setForm] = useState<InviteDraftState>(INITIAL_DRAFT);
  const [quotaEmails, setQuotaEmails] = useState<Set<string>>(() => new Set());
  const [optimisticInvites, setOptimisticInvites] = useState<OptimisticShareInvite[]>([]);
  const [failedInvites, setFailedInvites] = useState<FailedShareInvite[]>([]);
  const [freshEmails, setFreshEmails] = useState<Set<string>>(() => new Set());

  const displayChips = applyQuotaToEmailChips(form.chips, quotaEmails, form.role);
  const suggestions = filterCollaboratorSuggestions(
    collaborators,
    members,
    displayChips,
    form.draft,
  );
  const boundedIndex =
    suggestions.length > 0 ? Math.min(form.activeSuggestionIndex, suggestions.length - 1) : 0;

  const draftChip =
    form.draft.trim().length > 0 ? classifyEmailChip(form.draft, members) : undefined;
  const candidateChips =
    draftChip && !displayChips.some((chip) => chip.normalized === draftChip.normalized)
      ? [...displayChips, draftChip]
      : displayChips;
  const sendableEmails = candidateChips.filter(isSendableEmailChip).map((chip) => chip.normalized);

  function checkQuotaForChips(chipsToCheck: readonly EmailChip[], inviteRole: WorkspaceInviteRole) {
    if (inviteRole !== "member") return;
    const emails = chipsToCheck.filter(isSendableEmailChip).map((chip) => chip.normalized);
    if (emails.length === 0) return;
    checkInvitations.mutate(
      { id: workspaceId, emails, role: "member" },
      {
        onSuccess: ({ results }) => {
          setQuotaEmails((prev) => {
            const next = new Set(prev);
            for (const item of results) {
              const key = item.email.toLocaleLowerCase();
              if (item.needsUpgrade) next.add(key);
              else next.delete(key);
            }
            return next;
          });
        },
      },
    );
  }

  function reset() {
    setForm(INITIAL_DRAFT);
    setQuotaEmails(new Set());
    setOptimisticInvites([]);
    setFailedInvites([]);
    setFreshEmails(new Set());
  }

  function commitDraft(raw: string): EmailChip[] {
    const next = appendEmailChips(form.chips, raw, members);
    setForm((prev) => ({
      ...prev,
      chips: next,
      draft: "",
      suggestionsOpen: false,
      activeSuggestionIndex: 0,
      submitError: undefined,
    }));
    checkQuotaForChips(next, form.role);
    return next;
  }

  function sendEmails(emails: readonly string[], inviteRole: WorkspaceInviteRole) {
    if (emails.length === 0) return;
    const normalizedSet = new Set(emails.map((email) => email.toLocaleLowerCase()));

    setForm((prev) => ({ ...prev, submitError: undefined }));
    setFailedInvites((prev) =>
      prev.filter((item) => !normalizedSet.has(item.email.toLocaleLowerCase())),
    );
    setOptimisticInvites((prev) => [
      ...emails.map((email) => ({ email, role: inviteRole })),
      ...prev.filter((item) => !normalizedSet.has(item.email.toLocaleLowerCase())),
    ]);

    createInvitations.mutate(
      { id: workspaceId, emails: [...emails], role: inviteRole },
      {
        onSuccess: ({ results }) => {
          setOptimisticInvites((prev) =>
            prev.filter((item) => !normalizedSet.has(item.email.toLocaleLowerCase())),
          );
          const sentInvitations: WorkspaceInvitation[] = [];
          let sentCount = 0;
          const newFailed: FailedShareInvite[] = [];
          let rateLimited = false;

          for (const item of results) {
            if (item.status === "sent") {
              sentCount += 1;
              if (item.invitation) sentInvitations.push(item.invitation);
            } else if (item.status === "failed") {
              newFailed.push({
                email: item.email,
                role: inviteRole,
                message: "Could not send email",
              });
            } else if (item.status === "rateLimited") {
              rateLimited = true;
            }
          }

          if (sentInvitations.length > 0) {
            queryClient.setQueryData<WorkspaceInvitation[]>(
              workspacesQueryKeys.invitations(api.origin, workspaceId),
              (existing) => {
                const byId = new Map((existing ?? []).map((inv) => [inv.id, inv]));
                for (const inv of sentInvitations) byId.set(inv.id, inv);
                return [...byId.values()].toSorted(
                  (left, right) => right.createdAt - left.createdAt,
                );
              },
            );
            setFreshEmails((prev) => {
              const next = new Set(prev);
              for (const inv of sentInvitations) next.add(inv.email.toLocaleLowerCase());
              return next;
            });
          }

          if (sentCount > 0) {
            toast.success(sentCount === 1 ? "Invited 1 person" : `Invited ${sentCount} people`);
          }

          if (newFailed.length > 0) {
            setFailedInvites((prev) => [
              ...newFailed,
              ...prev.filter(
                (item) =>
                  !newFailed.some(
                    (added) => added.email.toLocaleLowerCase() === item.email.toLocaleLowerCase(),
                  ),
              ),
            ]);
          }

          if (rateLimited) {
            setForm((prev) => ({
              ...prev,
              submitError: "You have reached the daily invitation limit (50 per day).",
            }));
          }
        },
        onError: (error) => {
          setOptimisticInvites((prev) =>
            prev.filter((item) => !normalizedSet.has(item.email.toLocaleLowerCase())),
          );
          if (workspaceErrorCode(error) === undefined) {
            setFailedInvites((prev) => [
              ...emails.map((email) => ({
                email,
                role: inviteRole,
                message: "Could not send email",
              })),
              ...prev.filter((item) => !normalizedSet.has(item.email.toLocaleLowerCase())),
            ]);
            return;
          }
          setForm((prev) => ({ ...prev, submitError: inviteRequestErrorMessage(error) }));
        },
      },
    );
  }

  function handleSubmit() {
    const committed = form.draft.trim().length > 0 ? commitDraft(form.draft) : form.chips;
    const toSend = committed.filter(isSendableEmailChip).map((chip) => chip.normalized);
    if (toSend.length === 0) return;
    setForm((prev) => ({
      ...prev,
      chips: committed.filter((chip) => !isSendableEmailChip(chip)),
      draft: "",
      suggestionsOpen: false,
    }));
    sendEmails(toSend, form.role);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (form.suggestionsOpen && suggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setForm((prev) => ({
          ...prev,
          activeSuggestionIndex: (boundedIndex + 1) % suggestions.length,
        }));
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setForm((prev) => ({
          ...prev,
          activeSuggestionIndex: (boundedIndex - 1 + suggestions.length) % suggestions.length,
        }));
        return;
      }
      if (event.key === "Enter") {
        const picked = suggestions[boundedIndex];
        if (picked) {
          event.preventDefault();
          commitDraft(picked.email);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setForm((prev) => ({ ...prev, suggestionsOpen: false }));
        return;
      }
    }

    if (event.key === "Enter" || event.key === "," || event.key === " ") {
      if (form.draft.trim().length > 0) {
        event.preventDefault();
        commitDraft(form.draft);
      } else if (event.key === "Enter" && sendableEmails.length > 0) {
        event.preventDefault();
        handleSubmit();
      }
      return;
    }

    if (event.key === "Backspace" && form.draft.length === 0 && form.chips.length > 0) {
      setForm((prev) => ({ ...prev, chips: prev.chips.slice(0, -1) }));
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text");
    if (!/[\s,;]+/.test(pasted)) return;
    event.preventDefault();
    commitDraft(`${form.draft} ${pasted}`);
  }

  const inviteRow: Omit<WorkspaceShareInviteRowProps, "workspaceName"> = {
    chips: displayChips,
    draft: form.draft,
    role: form.role,
    suggestions,
    activeSuggestionIndex: boundedIndex,
    showSuggestions: form.suggestionsOpen && suggestions.length > 0,
    canSubmit: sendableEmails.length > 0,
    submitting: createInvitations.isPending,
    ...(form.submitError !== undefined && { submitError: form.submitError }),
    onDraftChange: (value) =>
      setForm((prev) => ({
        ...prev,
        draft: value,
        suggestionsOpen: value.trim().length > 0,
        activeSuggestionIndex: 0,
        submitError: undefined,
      })),
    onDraftFocus: () => {
      if (form.draft.trim().length > 0) {
        setForm((prev) => ({ ...prev, suggestionsOpen: true }));
      }
    },
    onDraftBlur: () => {
      setForm((prev) => ({ ...prev, suggestionsOpen: false }));
      if (form.draft.trim().length > 0) commitDraft(form.draft);
    },
    onDraftKeyDown: handleKeyDown,
    onDraftPaste: handlePaste,
    onRemoveChip: (normalized) =>
      setForm((prev) => ({
        ...prev,
        chips: prev.chips.filter((chip) => chip.normalized !== normalized),
      })),
    onPickSuggestion: (collaborator) => commitDraft(collaborator.email),
    onRoleChange: (role) => {
      setForm((prev) => ({ ...prev, role }));
      checkQuotaForChips(form.chips, role);
    },
    onInviteAsGuest: () => setForm((prev) => ({ ...prev, role: "guest" })),
    onSubmit: handleSubmit,
  };

  return {
    inviteRow,
    optimisticInvites,
    failedInvites,
    freshEmails,
    sendEmails,
    reinvite: createInvitations,
    reset,
  };
}
