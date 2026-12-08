import type { RevokedDevice } from "@sigo/access/contract";

import { Button, SettingsRow } from "../../ui/index.ts";

// Revoked or denied devices and "Restore" (UI entry point for `sigo devices restore`). DeskDevices omits
// this section; it reuses device-row styling inside the devices card with the deviation recorded in
// manifest (SIGO-166). Revocation deletes the device record, leaving only its ID and revocation time.

const SHORT_ID = 12;

function day(at: number) {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function RevokedDevices({
  devices,
  pending,
  onRestore,
}: {
  devices: RevokedDevice[];
  pending: boolean;
  onRestore: (deviceId: string) => void;
}) {
  if (devices.length === 0) return null;
  return (
    <section
      aria-label="Revoked or denied devices"
      className="flex flex-col not-first:ml-panel-p not-first:border-t not-first:border-line-hair"
    >
      <p className="m-0 pt-3 pr-panel-p text-body-sm text-fg-muted">
        Revoked or denied ({devices.length}). Your account cannot authorize them again; restore if
        revoked by mistake.
      </p>
      <div role="list" className="flex flex-col">
        {devices.map(({ id, revokedAt }) => (
          <SettingsRow
            key={id}
            role="listitem"
            aria-label={id.slice(0, SHORT_ID)}
            label={<span className="font-mono font-normal">{id.slice(0, SHORT_ID)}</span>}
            description={`Revoked ${day(revokedAt)}`}
            className="gap-3.5 px-0 pr-panel-p not-first:ml-0 not-first:border-t-0"
          >
            <Button
              type="button"
              variant="secondary"
              size="small"
              disabled={pending}
              onClick={() => onRestore(id)}
            >
              Restore
            </Button>
          </SettingsRow>
        ))}
      </div>
    </section>
  );
}
