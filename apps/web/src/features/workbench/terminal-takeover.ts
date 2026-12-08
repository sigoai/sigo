// Notice when take control is rejected (HTTP 409, SIGO-175): a local Host takes control on `take` and writes the following keystroke immediately to core;
// a remote Host waits for a lease, so on rejection this input was not sent. Copy must clarify this without encouraging duplicate typing.

/**
 * Notice shown when input control was just claimed by another device.
 *
 * @param takesBeforeArbitration Whether the Host already wrote to the terminal before arbitration (true for local Host, false for remote Host).
 */
export function takeoverConflictMessage(takesBeforeArbitration: boolean | undefined): string {
  return takesBeforeArbitration
    ? "Another device just took control. This input was already written to the terminal and will not be sent again; type here to take control back."
    : "Another device just took control. This input was not sent; type here to take control back.";
}

/** Overall takeover failure notice: 409 explains whether input was sent; other failures ask to retry. */
export function takeoverFailureMessage(
  conflict: boolean,
  takesBeforeArbitration: boolean | undefined,
): string {
  return conflict
    ? takeoverConflictMessage(takesBeforeArbitration)
    : "Could not take control. Please try again.";
}
