import { larkCredentialsSchema, type larkSettingsSchema } from "@sigo/accounts/contract";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { z } from "zod";

import { Button, Input, DialogTitle, DialogDescription } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import type { AccountTransport } from "../account/account-transport.ts";
import { openBeside, openTab } from "../account/page-location.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { larkMessages, writeLark } from "./workspace-lark-api.ts";
import type { Changes } from "./workspace-lark-changes.tsx";

export interface Props {
  transport: AccountTransport;
  id: string;
  name: string;
  settings: z.infer<typeof larkSettingsSchema> & { address?: string | undefined };
  refresh: () => void;
  replacement?: Changes;
}

function RedirectUrl({ callback }: { callback: string }) {
  const copy = useMutation({
    gcTime: 0,
    mutationFn: () => copyText(callback, "Select and copy the URL manually."),
  });
  return (
    <div>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          Redirect URL
          <p className="font-mono text-label break-all text-fg-muted select-all">{callback}</p>
        </div>
        <Button type="button" size="small" variant="ghost" onClick={() => copy.mutate()}>
          {copy.data ? "Copied" : "Copy URL"}
        </Button>
      </div>
      <p className="text-label text-fg-subtle">
        Add this URL to the app in Lark before signing in. If you see 20029, check the URL and wait
        a minute before trying again.
      </p>
    </div>
  );
}

export function Credentials({
  transport,
  id,
  settings,
  replacement,
  refresh,
  reset,
  start,
}: Props & { reset: () => void; start: (attempt: string) => void }) {
  const desktop = useDesktopHost();
  const rotation = settings.app && !replacement;
  const [appId, setAppId] = useState(rotation ? (settings.app?.appId ?? "") : "");
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState<keyof typeof larkMessages>();
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const parsed = larkCredentialsSchema.safeParse({
      appId,
      secret: new FormData(form).get("secret"),
    });
    if (!parsed.success) {
      setError(
        larkCredentialsSchema.shape.appId.safeParse(appId).success ? "bad_secret" : "bad_id",
      );
      return;
    }
    const tab = desktop || rotation ? undefined : openTab("Opening Lark");
    setError(undefined);
    setPending(true);
    form.reset();
    setFilled(false);
    const result = await writeLark(transport, (api) =>
      rotation
        ? api.rotate({ id, secret: parsed.data.secret })
        : api.start({
            id,
            ...parsed.data,
            ...(replacement && { replace: replacement.connection }),
          }),
    );
    setPending(false);
    if (typeof result === "string") {
      tab?.close();
      setError(result);
    } else if ("launch" in result) {
      start(result.attempt);
      if (tab) tab.go(result.launch);
      else openBeside(result.launch);
    } else {
      reset();
      refresh();
    }
  }
  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-5 text-body">
      {!rotation && (
        <>
          {replacement ? (
            <>
              <DialogTitle>Replace Lark app</DialogTitle>
              <DialogDescription>
                The current app keeps working until you sign in with the new one and confirm{" "}
                {settings.app?.company}.
              </DialogDescription>
            </>
          ) : (
            <p className="text-fg-muted">
              Create a Lark app with no permissions, or use an existing app, even a Bot's. Sigo
              stores the App Secret, so it can act as that app.
            </p>
          )}
          <RedirectUrl callback={settings.callback} />
          <Input
            label="App ID"
            value={appId}
            disabled={pending}
            onChange={(event) => setAppId(event.target.value)}
            error={error === "bad_id" && larkMessages.bad_id}
          />
        </>
      )}
      <Input
        name="secret"
        type="password"
        autoComplete="new-password"
        maxLength={512}
        label={rotation ? "New App Secret" : "App Secret"}
        disabled={pending}
        onChange={(event) => setFilled(event.target.value.length > 0)}
        error={error === "bad_secret" && larkMessages.bad_secret}
      />
      <p className="text-label text-fg-subtle">
        {rotation
          ? "The current secret stays in use until Lark accepts the new one. You cannot see it again after saving."
          : "Sign in as the Owner to confirm the company. Until then, nobody can use this app to sign in."}
      </p>
      {error && error !== "bad_id" && error !== "bad_secret" && (
        <p role="alert" className="text-danger">
          {larkMessages[error]}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {settings.app && (
          <Button type="button" disabled={pending} onClick={reset}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={!appId.trim() || !filled || pending}>
          {pending ? "Checking..." : rotation ? "Save App Secret" : "Continue with Lark"}
        </Button>
      </div>
    </form>
  );
}
