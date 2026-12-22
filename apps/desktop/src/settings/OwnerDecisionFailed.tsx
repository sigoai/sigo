import type { Accessor } from "nsh";

import { SettingsNotice } from "../ui/index.ts";

/** A decision about a device that did not happen, because the device or the request changed. */
export function OwnerDecisionFailed(props: { readonly failed: Accessor<boolean> }) {
  return (
    <>
      {() =>
        props.failed() ? (
          <SettingsNotice
            testID="desk-settings-devices-error"
            role="alert"
            title="That didn't go through"
            description="The device or its request has changed. Check it, then try again"
          />
        ) : null
      }
    </>
  );
}
