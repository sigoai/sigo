import type {
  PendingTerminalCreation,
  TerminalCreationReconciliation,
  TerminalTarget,
} from "./new-terminal.ts";

// New terminal outcome projection: the blocking problem shown under the form and the banner for a lost
// create receipt (SIGO-260), derived without resending creation.

export interface CreatedTerminal {
  environmentId: string;
  coreId: string;
  spaceId: string;
  tabId: string | undefined;
  paneId: string;
}

export interface CreationBanner {
  readonly tone: "default" | "destructive";
  readonly text: string;
  readonly openCreated?: CreatedTerminal;
}

interface OutcomeInput {
  readonly pendingUnknown: PendingTerminalCreation | undefined;
  readonly reconciliation: TerminalCreationReconciliation | undefined;
  readonly targets: readonly TerminalTarget[];
  readonly layoutsLoaded: boolean;
  readonly draftProblem: string;
  readonly layoutIsError: boolean;
  readonly editError: unknown;
  readonly rejection: string | undefined;
  readonly obsolete: boolean;
}

export function creationOutcome(input: OutcomeInput): {
  readonly problem: string;
  readonly banner: CreationBanner | undefined;
  /** Submit stays blocked while a lost receipt is being checked or already confirmed created. */
  readonly submitBlocked: boolean;
} {
  const checking =
    input.pendingUnknown !== undefined &&
    input.reconciliation !== undefined &&
    input.reconciliation.status !== "not_found";
  if (input.pendingUnknown && input.reconciliation) {
    return {
      problem: "",
      banner: reconcileBanner(input.pendingUnknown, input.reconciliation),
      submitBlocked: checking,
    };
  }
  if (!input.targets.length && input.layoutsLoaded)
    return {
      problem: "No Spaces on this computer yet. Create one from the sidebar first.",
      banner: undefined,
      submitBlocked: checking,
    };
  if (input.draftProblem)
    return { problem: input.draftProblem, banner: undefined, submitBlocked: checking };
  if (input.layoutIsError)
    return {
      problem: "Could not read this Space's layout. Try again later.",
      banner: undefined,
      submitBlocked: checking,
    };
  if (input.editError)
    return {
      problem: input.rejection ?? "Could not create terminal. Please try again.",
      banner: undefined,
      submitBlocked: checking,
    };
  if (input.obsolete)
    return {
      problem: "The pane to split is no longer there. Choose another placement.",
      banner: undefined,
      submitBlocked: checking,
    };
  return { problem: "", banner: undefined, submitBlocked: checking };
}

function reconcileBanner(
  pending: PendingTerminalCreation,
  reconciliation: TerminalCreationReconciliation,
): CreationBanner {
  if (reconciliation.status === "checking") {
    return {
      tone: "default",
      text: "Creation outcome unknown. Checking the shared directory; do not create again.",
    };
  }
  if (reconciliation.status === "found_in_layout") {
    return {
      tone: "default",
      text: "Confirmed in the shared directory and layout that the terminal was created.",
      openCreated: {
        environmentId: pending.environmentId,
        coreId: pending.coreId,
        spaceId: pending.spaceId,
        tabId: reconciliation.tabId ?? pending.tabId,
        paneId: reconciliation.paneId,
      },
    };
  }
  if (reconciliation.status === "found_in_directory") {
    return {
      tone: "default",
      text: `Found the new terminal (${reconciliation.address}) in the shared directory. Do not create again.`,
    };
  }
  return {
    tone: "destructive",
    text: "Checked the shared directory after reconnecting and did not find a new terminal. You can submit again.",
  };
}
