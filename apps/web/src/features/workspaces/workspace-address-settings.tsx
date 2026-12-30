import { workspaceAddressSchema } from "@sigo/workspaces/contract";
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
  Input,
  SettingsRow,
} from "../../ui/index.ts";
import type { AccountTransport } from "../account/account-transport.ts";

interface Props {
  transport: AccountTransport;
  id: string;
  address: string | undefined;
  refresh: () => void;
}

export function WorkspaceAddressSettings({ transport, id, address, refresh }: Props) {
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
  const parsed = workspaceAddressSchema.safeParse(draft);
  const error =
    workspaceErrorCode(save.error) === "LARK_ADDRESS_TAKEN"
      ? "This address is already in use. Choose another."
      : save.isError
        ? "Could not save the address. Reload settings and try again."
        : draft && !parsed.success
          ? "Use 3 to 63 letters or digits, with single hyphens between them. Choose a name other than a reserved word such as login or admin."
          : undefined;
  return (
    <SettingsRow label="Workspace address">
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
            {address ?? "Set address"}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Workspace address</DialogTitle>
          <DialogDescription>
            Share this address with colleagues to sign in with Lark. Previous addresses keep
            working.
          </DialogDescription>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (parsed.success && !save.isPending) save.mutate(parsed.data);
            }}
          >
            <Input
              label="Workspace address"
              value={draft ?? ""}
              maxLength={63}
              autoCapitalize="none"
              spellCheck={false}
              disabled={save.isPending}
              error={error}
              onChange={(event) => {
                save.reset();
                setDraft(event.target.value);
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
                disabled={!parsed.success || parsed.data === address}
              >
                Save address
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsRow>
  );
}
