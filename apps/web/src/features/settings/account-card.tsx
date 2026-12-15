import type { ReactNode } from "react";

import { SettingsGroup } from "../../ui/index.ts";

/**
 * Signed-in account card at the top of Account and devices (DeskDevices), shared by Desktop and Web: a 36px initial,
 * the account name, one detail line, and the card's actions on the right.
 */
export function AccountCard({
  name,
  detail,
  children,
}: {
  readonly name: string;
  readonly detail: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <SettingsGroup className="min-h-16 flex-row flex-wrap items-center gap-3 px-3 py-2">
      <span
        aria-hidden="true"
        className="grid size-9 flex-none place-items-center rounded-capsule bg-fill-strong text-body-lg font-semibold text-fg"
      >
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="flex min-w-50 flex-1 flex-col gap-0.5">
        <span className="text-body-lg font-semibold">{name}</span>
        <span className="text-label text-fg-subtle">{detail}</span>
      </span>
      {children}
    </SettingsGroup>
  );
}
