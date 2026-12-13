import { CliFailure } from "./output.ts";

export function operationApprovalFailure(
  result:
    | { kind: "approval_required"; requestId: string }
    | { kind: "error"; code: "caller_identity_unavailable" | "approval_unavailable" },
): CliFailure {
  if (result.kind === "approval_required")
    return new CliFailure(
      "approval_required",
      "The operation requires approval in Inbox.",
      "Open Inbox to review the Request.",
      result.requestId,
    );
  return result.code === "caller_identity_unavailable"
    ? new CliFailure(
        "failed",
        "The Computer service could not verify the calling process.",
        "Check the local core and try again from an ordinary shell.",
      )
    : new CliFailure(
        "failed",
        "The Computer service could not create an approval Request.",
        "Resolve pending Requests in Inbox and try again.",
      );
}
