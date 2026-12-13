import { terminalAttachStatusSchema } from "@sigo/host-daemon/protocol-client";

import { rejectRemoteComputer } from "./computers.ts";
import { CliFailure } from "./output.ts";

export type AttachStatusAction =
  | { kind: "approval"; failure: CliFailure; requestId: string }
  | { kind: "failure"; failure: CliFailure }
  | { kind: "retry" };

/** Maps a non-binary attach channel message to an approval, a terminal failure, or a retry. */
export function interpretAttachStatus(
  bytes: Buffer,
  environmentId: string,
  options: { waitingForCloud: boolean; hasCursor: boolean },
): AttachStatusAction {
  const status = terminalAttachStatusSchema.parse(JSON.parse(bytes.toString("utf8")));
  if (status.kind === "approval_required") {
    return {
      kind: "approval",
      requestId: status.requestId,
      failure: new CliFailure(
        "approval_required",
        `Request ${status.requestId} is waiting for approval in the Inbox.`,
        "Keep this attachment open and approve the Request.",
        status.requestId,
      ),
    };
  }
  if (status.kind === "error") {
    const { code } = status;
    switch (code) {
      case "computer_offline":
      case "failed":
        if (options.hasCursor || options.waitingForCloud) return { kind: "retry" };
        break;
      case "invalid_request":
        return {
          kind: "failure",
          failure: new CliFailure(
            "failed",
            "The Computer refused the Terminal attachment.",
            "sigo status",
          ),
        };
      case "approval_unavailable":
        return {
          kind: "failure",
          failure: new CliFailure(
            "failed",
            "The Computer could not accept another approval Request.",
            "sigo inbox",
          ),
        };
      case "caller_identity_unavailable":
        return {
          kind: "failure",
          failure: new CliFailure(
            "failed",
            "The Computer could not identify this caller.",
            "sigo status",
          ),
        };
    }
    rejectRemoteComputer({ kind: "error", code }, environmentId);
  }
  rejectRemoteComputer(status, environmentId);
}
