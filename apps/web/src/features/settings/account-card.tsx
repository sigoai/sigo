import type { ReactNode } from "react";

import { SettingsGroup, SettingsRow } from "../../ui/index.ts";

/**
 * Signed-in account row at the top of Account and devices (DeskDevices), shared by Desktop and Web: a 36px initial,
 * the account name, one detail line, and the row's actions on the right. A 64px row of the open list (decision 0164).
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
    <SettingsGroup>
      <SettingsRow
        className="min-h-16 flex-wrap gap-3"
        leading={
          <span
            aria-hidden="true"
            className="grid size-9 place-items-center rounded-capsule bg-fill-strong text-body-xl font-semibold text-fg"
          >
            {name.slice(0, 1).toUpperCase()}
          </span>
        }
        label={<span className="text-body-xl leading-5 font-semibold">{name}</span>}
        description={detail}
      >
        {children}
      </SettingsRow>
    </SettingsGroup>
  );
}
