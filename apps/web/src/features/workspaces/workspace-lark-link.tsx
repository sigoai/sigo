import { useMutation } from "@tanstack/react-query";

import { Button, SettingsGroup, SettingsRow } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import type { AccountTransport } from "../account/account-transport.ts";
import { larkLink, larkWorkplaceLink } from "../account/lark-link.ts";

/** The sign-in and Lark Workplace links follow the Workspace URL set in General. */
export function LarkLinkSettings({
  transport,
  address,
}: {
  transport: AccountTransport;
  address: string;
}) {
  const service = new URL(transport.origin);
  const link = larkLink(service, address);
  return (
    <SettingsGroup>
      <SettingsRow
        label="Sign-in link"
        description={<span className="font-mono break-all select-all">{link}</span>}
      >
        <CopyButton key={link} text={link} label="Copy link" />
      </SettingsRow>
      <SettingsRow
        label="Lark Workplace"
        description="Paste this URL as the Web app homepage in Lark and publish a new version. Colleagues can then open Sigo from Workplace."
      >
        <CopyButton
          key={address}
          text={larkWorkplaceLink(service, address)}
          label="Copy homepage URL"
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const copy = useMutation({
    gcTime: 0,
    mutationFn: () => copyText(text, "Select and copy the sign-in link manually."),
  });
  return (
    <Button size="small" variant="ghost" onClick={() => copy.mutate()}>
      {copy.data ? "Copied" : label}
    </Button>
  );
}
