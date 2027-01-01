import { workspaceAddressFrom } from "@sigo/workspaces/contract";
import { createWorkspacesApi, workspaceErrorCode } from "@sigo/workspaces/headless";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  SettingsGroup,
  SettingsRow,
} from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import type { AccountTransport } from "../account/account-transport.ts";
import { larkLink, larkWorkplaceLink } from "../account/lark-link.ts";
import { LarkNameInput } from "../account/lark-name-input.tsx";

interface Props {
  transport: AccountTransport;
  id: string;
  address: string | undefined;
  refresh: () => void;
}

/** How colleagues get in: the Workspace's sign-in link, and the same link for Lark Workplace. */
export function LarkLinkSettings({ transport, id, address, refresh }: Props) {
  const service = new URL(transport.origin);
  const change = <ChangeLink transport={transport} id={id} address={address} refresh={refresh} />;
  if (!address)
    return (
      <SettingsGroup>
        <SettingsRow
          label="Sign-in link"
          description="Choose a short name for the link your colleagues will use."
        >
          {change}
        </SettingsRow>
      </SettingsGroup>
    );
  const link = larkLink(service, address);
  return (
    <SettingsGroup>
      <SettingsRow
        label="Sign-in link"
        description={<span className="font-mono break-all select-all">{link}</span>}
      >
        {change}
        <CopyButton text={link} label="Copy link" />
      </SettingsRow>
      <SettingsRow
        label="Lark Workplace"
        description="Paste this URL as the Web app homepage in Lark and publish a new version. Colleagues can then open Sigo from Workplace."
      >
        <CopyButton text={larkWorkplaceLink(service, address)} label="Copy homepage URL" />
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

function ChangeLink({ transport, id, address, refresh }: Props) {
  const [draft, setDraft] = useState<string>();
  const save = useMutation({
    retry: false,
    mutationFn: (value: string) =>
      createWorkspacesApi(transport).client.lark.address({ id, address: value }),
    onSuccess: () => {
      setDraft(undefined);
      refresh();
    },
  });
  const next = draft && workspaceAddressFrom(draft);
  const error =
    workspaceErrorCode(save.error) === "LARK_ADDRESS_TAKEN"
      ? "Another Workspace uses this name. Choose another."
      : save.isError
        ? "Could not save the link. Reload settings and try again."
        : draft && !next
          ? "Use 3 to 63 letters or digits. Hyphens may separate them. Some words, such as login or admin, are not available."
          : undefined;
  return (
    <Dialog
      open={draft !== undefined}
      onOpenChange={(open) => {
        if (save.isPending) return;
        save.reset();
        setDraft(open ? (address ?? "") : undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button size="small" variant="ghost">
          {address ? "Change…" : "Set up link…"}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{address ? "Change the sign-in link" : "Set up the sign-in link"}</DialogTitle>
        <DialogDescription>
          {address
            ? "Earlier links keep working."
            : "Colleagues open this link to sign in with Lark."}
        </DialogDescription>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (next && !save.isPending) save.mutate(next);
          }}
        >
          <LarkNameInput
            autoFocus
            value={draft ?? ""}
            disabled={save.isPending}
            error={error}
            onChange={(value) => {
              save.reset();
              setDraft(value);
            }}
          />
          <DialogFooter>
            <Button type="button" disabled={save.isPending} onClick={() => setDraft(undefined)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={save.isPending}
              disabled={!next || next === address}
            >
              Save link
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
