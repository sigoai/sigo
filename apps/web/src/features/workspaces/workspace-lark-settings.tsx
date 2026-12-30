import { larkCredentialsSchema, larkSettingsSchema } from "@sigo/accounts/contract";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { z } from "zod";

import { Button, Input, SettingsGroup, SettingsRow } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import type { AccountTransport } from "../account/account-transport.ts";
import { openBeside, openTab } from "../account/page-location.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { WorkspaceAddressSettings } from "./workspace-address-settings.tsx";
import { cancelLark, larkMessages, useLarkStatus, writeLark } from "./workspace-lark-api.ts";
import { VerificationSettings } from "./workspace-lark-verification.tsx";

interface Props {
  transport: AccountTransport;
  id: string;
  name: string;
  settings: z.infer<typeof larkSettingsSchema> & { address?: string | undefined };
  refresh: () => void;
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

function Company({
  name,
  company,
  confirm,
  pending,
}: {
  name: string;
  company: string | null;
  confirm: (value: string) => void;
  pending: boolean;
}) {
  const [draft, setDraft] = useState("");
  const value = company ?? draft.trim();
  return (
    <>
      {!company && (
        <Input
          label="Company name"
          value={draft}
          maxLength={256}
          onChange={(event) => setDraft(event.target.value)}
          hint="Enter the company name shown on Lark's consent page."
        />
      )}
      <div className="text-body">
        <strong>
          Connect {value || "your company"} to {name}?
        </strong>
        <p className="text-fg-muted">
          People at {value || "your company"} will be able to sign in with Lark. Publish the app in
          Lark so your colleagues can use it.
        </p>
      </div>
      <p className="text-label text-fg-subtle">
        Leaving {value || "your company"} does not end access. Remove people from Members when they
        leave.
      </p>
      <Button
        variant="primary"
        className="self-end"
        disabled={!value || pending}
        onClick={() => confirm(value)}
      >
        Connect {value || "company"}
      </Button>
    </>
  );
}

function Waiting({
  transport,
  id,
  name,
  attempt,
  refresh,
  reset,
  start,
}: Props & { attempt: string; reset: () => void; start: (attempt: string) => void }) {
  const desktop = useDesktopHost();
  const status = useLarkStatus(transport, id, attempt);
  const action = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async (company: string | null) => {
      if (company === "") {
        const tab = desktop ? undefined : openTab("Opening Lark");
        const result = await writeLark(transport, id, "POST", { attempt });
        if (typeof result === "string") {
          tab?.close();
          return result;
        }
        if ("launch" in result) {
          start(result.attempt);
          if (tab) tab.go(result.launch);
          else openBeside(result.launch);
        }
        return;
      }
      if (company === null) return cancelLark(transport, id, attempt);
      const result = await writeLark(transport, id, "PUT", { attempt, company });
      if (typeof result === "string") return result;
      refresh();
    },
    onSuccess: (_result, company) => {
      if (company === null) reset();
    },
  });
  const error = action.data ?? status.data?.error;
  const startAgain = error === "expired" || error === "identity_taken" || error === "sign_in_again";
  const showCompany = status.data?.status === "company" && !startAgain;
  return (
    <>
      {showCompany ? (
        <Company
          name={name}
          company={status.data?.company ?? null}
          pending={action.isPending}
          confirm={(value) => action.mutate(value)}
        />
      ) : (
        <div className="text-body">
          <strong>Finish in your browser</strong>
          <p className="text-fg-muted">
            Sign in with your company account in Lark. Come back here to confirm the company.
          </p>
          <p className="text-label text-fg-subtle">The app stays off until you confirm.</p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {larkMessages[error]}
        </p>
      )}
      {(status.isError || action.isError) && <p role="alert">{larkMessages.offline}</p>}
      <div className="flex justify-end gap-2">
        <Button disabled={action.isPending} onClick={() => action.mutate(null)}>
          Cancel
        </Button>
        {status.isError && <Button onClick={() => void status.refetch()}>Retry</Button>}
        {!showCompany && (
          <Button
            disabled={action.isPending}
            variant="primary"
            onClick={() => action.mutate(startAgain ? null : "")}
          >
            {startAgain ? "Start again" : "Open browser again"}
          </Button>
        )}
      </div>
    </>
  );
}

function Credentials({
  transport,
  id,
  settings,
  refresh,
  reset,
  start,
}: Props & { reset: () => void; start: (attempt: string) => void }) {
  const desktop = useDesktopHost();
  const [appId, setAppId] = useState(settings.app?.appId ?? "");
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
    const tab = desktop || settings.app ? undefined : openTab("Opening Lark");
    setError(undefined);
    setPending(true);
    form.reset();
    setFilled(false);
    const result = await writeLark(
      transport,
      id,
      settings.app ? "PATCH" : "POST",
      settings.app ? { secret: parsed.data.secret } : parsed.data,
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
      {!settings.app && (
        <>
          <p className="text-fg-muted">
            Create a Lark app with no permissions, or use an existing app, even a Bot's. Sigo stores
            the App Secret, so it can act as that app.
          </p>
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
        label={settings.app ? "New App Secret" : "App Secret"}
        disabled={pending}
        onChange={(event) => setFilled(event.target.value.length > 0)}
        error={error === "bad_secret" && larkMessages.bad_secret}
      />
      <p className="text-label text-fg-subtle">
        {settings.app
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
          {pending ? "Checking..." : settings.app ? "Save App Secret" : "Continue with Lark"}
        </Button>
      </div>
    </form>
  );
}

export function WorkspaceLarkSettings(props: Props) {
  const [attempt, setAttempt] = useState<string>();
  const [replace, setReplace] = useState(false);
  const [saved, setSaved] = useState(false);
  const { app } = props.settings;
  if (attempt && !app)
    return (
      <Waiting
        key={attempt}
        {...props}
        attempt={attempt}
        start={setAttempt}
        reset={() => setAttempt(undefined)}
      />
    );
  if (!app || replace)
    return (
      <Credentials
        {...props}
        start={setAttempt}
        reset={() => setReplace(false)}
        refresh={() => {
          setSaved(true);
          props.refresh();
        }}
      />
    );
  return (
    <>
      <SettingsGroup>
        <SettingsRow label="Company">{app.company}</SettingsRow>
        <WorkspaceAddressSettings
          transport={props.transport}
          id={props.id}
          address={props.settings.address}
          refresh={props.refresh}
        />
        <SettingsRow label="App ID">
          <span className="font-mono text-label">{app.appId}</span>
        </SettingsRow>
        <SettingsRow label="App Secret">
          <Button
            size="small"
            variant="ghost"
            onClick={() => {
              setSaved(false);
              setReplace(true);
            }}
          >
            Replace App Secret...
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <VerificationSettings id={props.id} company={app.company} />
      {saved && <p role="status">App Secret replaced.</p>}
      <p className="text-label text-fg-subtle">
        Leaving {app.company} does not end access. Remove people from Members when they leave.
      </p>
    </>
  );
}
