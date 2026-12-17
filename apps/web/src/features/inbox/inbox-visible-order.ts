import type { TerminalReference } from "@sigo/terminals/contract";

export function inboxTerminalKey({
  environmentId,
  coreId,
  terminalId: address,
}: TerminalReference): string {
  return JSON.stringify([environmentId, coreId, address]);
}

/** The rendered links already account for collapsed sections, snoozed rows, and helper depth. */
export function openAdjacentInboxTerminal(reference: TerminalReference, step: -1 | 1): void {
  const rows = [...document.querySelectorAll<HTMLAnchorElement>("a[data-inbox-entry]")].filter(
    (row) => !row.closest("[inert]") && row.checkVisibility({ visibilityProperty: true }),
  );
  const index = rows.findIndex((row) => row.dataset.inboxEntry === inboxTerminalKey(reference));
  if (index >= 0) rows[index + step]?.click();
}
