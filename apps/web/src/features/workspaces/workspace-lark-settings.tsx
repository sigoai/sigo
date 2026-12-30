import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  Button,
  Input,
  SettingsGroup,
  SettingsRow,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "../../ui/index.ts";
import { openBeside, openTab } from "../account/page-location.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { WorkspaceAddressSettings } from "./workspace-address-settings.tsx";
import { cancelLark, larkMessages, useLarkStatus, writeLark } from "./workspace-lark-api.ts";
import { openWorkspaceInBrowser } from "./workspace-lark-authorization.ts";
import {
  LarkChanges,
  useLarkChanges,
  riskMessage,
  type Changes,
} from "./workspace-lark-changes.tsx";
import { Credentials, RedirectUrl, type Props } from "./workspace-lark-credentials.tsx";
import { VerificationSettings } from "./workspace-lark-verification.tsx";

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
  replacement,
  attempt,
  refresh,
  reset,
  start,
}: Props & { attempt: string; reset: () => void; start: (attempt: string) => void }) {
  const status = useLarkStatus(transport, id, attempt);
  const action = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async (company: string | null) => {
      if (company === "") {
        const tab = openTab("Opening Lark");
        const result = await writeLark(transport, (api) => api.start({ id, attempt }));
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
      const result = await writeLark(transport, (api) =>
        api.confirm({
          id,
          attempt,
          company,
          ...(replacement && { replace: replacement.connection }),
        }),
      );
      if (typeof result === "string") return result;
      refresh();
    },
    onSuccess: (_result, company) => {
      if (company === null) reset();
    },
  });
  const error = action.data ?? status.data?.error;
  const startAgain =
    error === "wrong_company" ||
    error === "expired" ||
    error === "identity_taken" ||
    error === "sign_in_again";
  const showCompany = status.data?.status === "company" && !startAgain;
  return (
    <>
      {showCompany && replacement ? (
        <>
          <DialogTitle>Replace the {status.data?.company} app?</DialogTitle>
          <DialogDescription>
            Lark confirmed {status.data?.company}. The new app will handle sign-in after you
            confirm.
          </DialogDescription>
          {replacement.enabled && <p>Members have 7 days to verify again after you confirm.</p>}
          {replacement.atRisk > 0 && (
            <p role="alert">
              {riskMessage(replacement.atRisk)} Ask them to add a method before you replace the app.
            </p>
          )}
          <Button
            disabled={action.isPending}
            onClick={() => action.mutate(status.data?.company ?? null)}
          >
            Replace Lark app
          </Button>
        </>
      ) : showCompany ? (
        <Company
          name={name}
          company={status.data?.company ?? null}
          pending={action.isPending}
          confirm={(value) => action.mutate(value)}
        />
      ) : (
        <div className="text-body">
          {replacement ? (
            <DialogTitle>Check the new app in Lark</DialogTitle>
          ) : (
            <strong>Finish in your browser</strong>
          )}
          <p className="text-fg-muted">
            Sign in with your company account in Lark. Come back here to confirm the company.
          </p>
          <p className="text-label text-fg-subtle">
            {replacement ? "The current app still works." : "The app stays off until you confirm."}
          </p>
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
            {startAgain ? "Start again" : replacement ? "Open Lark again" : "Open browser again"}
          </Button>
        )}
      </div>
    </>
  );
}

function DesktopLarkSettings({ transport, id, settings, refresh }: Props) {
  const { app, address, callback } = settings;
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  return (
    <>
      {app ? (
        <SettingsGroup>
          <SettingsRow label="Company">
            <span className="max-w-72 break-words">{app.company}</span>
          </SettingsRow>
          <SettingsRow label="Workspace address">
            <span className="max-w-72 break-words">{address ?? "Not set"}</span>
          </SettingsRow>
          <SettingsRow label="App ID">
            <span className="max-w-72 font-mono text-label break-all">{app.appId}</span>
          </SettingsRow>
        </SettingsGroup>
      ) : (
        <RedirectUrl callback={callback} />
      )}
      <p className="text-body text-fg-muted">
        {app ? "Manage Lark settings" : "Connect a Lark app"} in your browser.
      </p>
      <Button
        variant="primary"
        className="self-end"
        onClick={() => openWorkspaceInBrowser(transport.origin, id, "lark")}
      >
        Open in browser
      </Button>
    </>
  );
}

export function WorkspaceLarkSettings(props: Props) {
  const desktop = useDesktopHost();
  return desktop ? <DesktopLarkSettings {...props} /> : <BrowserLarkSettings {...props} />;
}

function BrowserLarkSettings(props: Props) {
  const [attempt, setAttempt] = useState<string>();
  const [rotateSecret, setRotateSecret] = useState(false);
  const [saved, setSaved] = useState(false);
  const { app } = props.settings;
  const changes = useLarkChanges(props.transport, props.id, !!app);
  const client = useQueryClient();
  const [replacement, setReplacement] = useState<Changes>();
  const [replaced, setReplaced] = useState(false);
  const refresh = () => {
    props.refresh();
    void changes.refetch();
    void client.invalidateQueries({
      queryKey: ["service", props.transport.origin, "workspaces", "lark", "review"],
    });
  };
  const closeReplacement = () => {
    setReplacement(undefined);
    setAttempt(undefined);
  };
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
  if (!app || rotateSecret)
    return (
      <Credentials
        {...props}
        start={setAttempt}
        reset={() => setRotateSecret(false)}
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
              setRotateSecret(true);
            }}
          >
            Replace App Secret...
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <VerificationSettings id={props.id} company={app.company} />
      {changes.data ? (
        <LarkChanges
          transport={props.transport}
          id={props.id}
          name={props.name}
          review={changes.data}
          replace={() => {
            setReplaced(false);
            setReplacement(changes.data ?? undefined);
          }}
          refresh={refresh}
        />
      ) : changes.isError || changes.data === null ? (
        <Button onClick={refresh}>Refresh Lark settings</Button>
      ) : null}
      <Dialog
        open={!!replacement}
        onOpenChange={(open) => {
          if (!open) {
            if (attempt) void cancelLark(props.transport, props.id, attempt).catch(() => undefined);
            closeReplacement();
          }
        }}
      >
        <DialogContent>
          {replacement &&
            (attempt ? (
              <Waiting
                {...props}
                key={attempt}
                attempt={attempt}
                replacement={replacement}
                start={setAttempt}
                reset={() => setAttempt(undefined)}
                refresh={() => {
                  closeReplacement();
                  setReplaced(true);
                  refresh();
                }}
              />
            ) : (
              <Credentials
                {...props}
                replacement={replacement}
                start={setAttempt}
                reset={closeReplacement}
              />
            ))}
        </DialogContent>
      </Dialog>
      {replaced && (
        <p role="status">
          The new Lark app is active.{" "}
          {changes.data?.enabled && "Members have 7 days to verify again."}
        </p>
      )}
      {saved && <p role="status">App Secret replaced.</p>}
      <p className="text-label text-fg-subtle">
        Leaving {app.company} does not end access. Remove people from Members when they leave.
      </p>
    </>
  );
}
