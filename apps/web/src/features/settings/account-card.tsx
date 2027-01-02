import type { ReactNode } from "react";

import { SettingsGroup, SettingsRow } from "../../ui/index.ts";

/** Signed-in account row at the top of Account (DeskAccount). */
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
        className="min-h-11 flex-wrap gap-3.5 border-0 py-0"
        leading={
          <span
            aria-hidden="true"
            className="grid size-11 place-items-center rounded-capsule bg-fill-strong text-body-xl font-semibold text-fg"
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
