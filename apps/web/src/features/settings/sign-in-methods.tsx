import type { SignInMethodsList } from "@sigo/accounts/contract";
import { workspaceAddressSchema } from "@sigo/workspaces/contract";
import { useMutation } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  Input,
  SettingsGroup,
  SettingsRow,
} from "../../ui/index.ts";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { clearLark, larkResult, linkVerification } from "../account/lark-login.ts";
import { settingsLink } from "./settings-links.ts";
import {
  addMethod,
  removeMethod,
  useMethods,
  type Method,
  type Provider,
} from "./sign-in-methods-api.ts";

const names = { github: "GitHub", google: "Google", apple: "Apple", lark: "Lark" };
const errors: Record<string, string> = {
  email_taken:
    "The method was added. Another account uses that email, so your email stayed the same.",
  identity_taken:
    "That sign-in belongs to another account. Use a different account with this provider.",
  unavailable: "Check the Workspace address or ask the Owner to confirm Lark is set up.",
  sign_in_again: "Sign in again before changing your methods.",
  last_method: "Add another method before you remove this one.",
  changed: "Your methods changed on another device. Review the list before removing a method.",
  failed: "Sign-in did not finish. Add the method again.",
};

function recommendation(company?: string) {
  return (
    "Keep access to your account if you leave " +
    (company ?? "your company") +
    " or lose your Lark account."
  );
}

export function SignInMethodsLink({ service }: { service: URL }) {
  const { query } = useMethods(service);
  const navigate = useNavigate();
  if (!query.data) return null;
  return (
    <Button
      variant="secondary"
      size="small"
      className="self-start"
      onClick={() => void navigate(settingsLink("methods", true))}
    >
      Sign-in methods
    </Button>
  );
}

export function SignInSuggestion({ service }: { service?: URL }) {
  const scope = useAccountScope();
  const selected = service ?? scope.service;
  return selected && <Suggestion service={selected} />;
}

function Suggestion({ service }: { service: URL }) {
  const { query, account } = useMethods(service, true);
  const navigate = useNavigate();
  const [skipped, setSkipped] = useState(false);
  const methods = query.data;
  if (
    !account ||
    skipped ||
    !methods?.available.length ||
    methods.methods.length !== 1 ||
    methods.methods[0]?.provider !== "lark"
  )
    return null;
  const key = "sigo:sign-in-suggestion:" + JSON.stringify([service.origin, account]);
  try {
    if (localStorage.getItem(key) === "1") return null;
  } catch {
    // Private browsing may disable storage. The current page still supports Skip.
  }
  function dismiss() {
    setSkipped(true);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // The in-memory dismissal lasts until the next page load.
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent>
        <DialogTitle>Add another way to sign in</DialogTitle>
        <DialogDescription>{recommendation(methods.methods[0]?.company)}</DialogDescription>
        <DialogFooter>
          <Button variant="secondary" onClick={dismiss}>
            Skip
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              dismiss();
              void navigate({ to: "/", search: { settings: "methods" } });
            }}
          >
            Add method…
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MethodDialog({
  selection,
  methods,
  onAdd,
  onRemove,
  close,
  pending,
}: {
  selection: "add" | Method;
  methods: SignInMethodsList;
  onAdd: (provider: Provider) => void;
  onRemove: (method: Method) => void;
  close: () => void;
  pending: boolean;
}) {
  const [address, setAddress] = useState<string>();
  const parsed = workspaceAddressSchema.safeParse(address);
  const add = selection === "add";
  const name = add ? "" : names[selection.provider];
  const others = methods.methods
    .filter((item) => add || item.id !== selection.id)
    .map((item) => names[item.provider])
    .join(" or ");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent>
        <DialogTitle>{add ? "Add a sign-in method" : "Remove " + name + "?"}</DialogTitle>
        <DialogDescription>
          {add
            ? "Sign in with the account you want to add."
            : "You can still sign in with " +
              others +
              ". " +
              (selection.impacts.length
                ? "Your access to these Workspaces pauses until you verify again."
                : "Your Bots and computers stay with you.")}
        </DialogDescription>
        {add
          ? methods.available.map((provider) => (
              <Button
                key={provider}
                disabled={pending}
                variant="secondary"
                onClick={() => onAdd(provider)}
              >
                Continue with {names[provider]}
              </Button>
            ))
          : selection.impacts.length > 0 && (
              <ul aria-label="Workspaces where access will pause">
                {selection.impacts.map((item) => (
                  <li key={item.id}>{item.name}</li>
                ))}
              </ul>
            )}
        {add &&
          methods.lark.map((target) => (
            <Button
              key={target.id}
              disabled={pending}
              variant="secondary"
              onClick={() => onAdd({ target: target.id })}
            >
              Continue with Lark for {target.name}
            </Button>
          ))}
        {add &&
          methods.larkAddress &&
          (address === undefined ? (
            <Button variant="secondary" disabled={pending} onClick={() => setAddress("")}>
              Continue with Lark by address
            </Button>
          ) : (
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (parsed.success && !pending) onAdd({ address: parsed.data });
              }}
            >
              <Input
                label="Workspace address"
                value={address}
                autoCapitalize="none"
                spellCheck={false}
                disabled={pending}
                error={
                  address && !parsed.success && "Check the address or ask the Workspace Owner."
                }
                onChange={(event) => setAddress(event.target.value)}
              />
              <Button type="submit" loading={pending} disabled={!parsed.success}>
                Continue with Lark
              </Button>
            </form>
          ))}
        <DialogFooter>
          <Button disabled={pending} variant="secondary" onClick={close}>
            Cancel
          </Button>
          {!add && (
            <Button loading={pending} variant="destructive" onClick={() => onRemove(selection)}>
              Remove {name}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SignInMethods({ service }: { service: URL }) {
  const { query } = useMethods(service);
  const session = useBrowserAccountSession(service);
  const navigate = useNavigate();
  const path = useLocation({ select: (item) => item.pathname + item.searchStr });
  const lark = larkResult(service, path);
  const larkLink = useMutation({
    mutationFn: (pending: string) => linkVerification(service, pending),
    retry: false,
    onSuccess: async (result) => {
      clearLark(service);
      if ("linked" in result) {
        setMessage("Lark added.");
        await query.refetch();
      } else setError(errors.identity_taken);
    },
    onError: () => {
      clearLark(service);
      setError("Lark sign-in expired. Add the method again.");
    },
  });
  const result = useSearch({ strict: false, select: (search) => search.methodResult });
  const provider = useSearch({ strict: false, select: (search) => search.methodProvider });
  const [selection, setSelection] = useState<"add" | Method>();
  const [message, setMessage] = useState(
    result === "added" && provider ? names[provider] + " added." : undefined,
  );
  const [error, setError] = useState(result && result !== "added" ? errors[result] : undefined);
  const change = useMutation({
    mutationFn: (method: Provider | Method) =>
      typeof method === "string" || "target" in method || "address" in method
        ? addMethod(service, method)
        : removeMethod(service, method),
    retry: false,
    onSuccess: async (_, method) => {
      if (typeof method === "string" || "target" in method || "address" in method) return;
      setSelection(undefined);
      setMessage(names[method.provider] + " removed.");
      await query.refetch();
    },
    onError: (reason) => {
      setSelection(undefined);
      setError(errors[reason.message] ?? "Check your connection and try again.");
      void query.refetch();
    },
  });
  const methods = query.data;
  if (!methods) {
    if (query.isPending && session.data) return <p role="status">Loading sign-in methods</p>;
    return (
      <Button variant="secondary" onClick={() => void query.refetch()}>
        Could not load sign-in methods. Try again
      </Button>
    );
  }
  const last = methods.methods.length === 1;
  const onlyLark = last && methods.methods[0]?.provider === "lark";
  const choose = (item: "add" | Method) => {
    clearLark(service);
    setMessage(undefined);
    setError(undefined);
    setSelection(item);
  };
  const add = (methods.available.length > 0 || methods.lark.length > 0 || methods.larkAddress) && (
    <Button
      variant="primary"
      className="self-start"
      disabled={!methods.fresh}
      onClick={() => choose("add")}
    >
      Add method…
    </Button>
  );
  return (
    <>
      {onlyLark && add && (
        <SettingsRow
          label="Add another way to sign in"
          description={recommendation(methods.methods[0]?.company)}
        >
          {add}
        </SettingsRow>
      )}
      <SettingsGroup aria-label="Your sign-in methods">
        {methods.methods.map((item) => (
          <SettingsRow key={item.id} label={names[item.provider]} description={item.company}>
            <Button
              size="small"
              variant="secondary"
              aria-label={"Remove " + names[item.provider] + "…"}
              disabled={last || !methods.fresh}
              onClick={() => choose(item)}
            >
              Remove…
            </Button>
          </SettingsRow>
        ))}
      </SettingsGroup>
      {last && (
        <p className="text-body text-fg-muted">Add another method before you remove this one.</p>
      )}
      {!onlyLark && add}
      {!methods.fresh && (
        <Button
          variant="secondary"
          onClick={() => {
            void navigate({
              to: "/login",
              search: {
                redirect: "/?service=" + encodeURIComponent(service.origin) + "&settings=methods",
              },
            });
          }}
        >
          Sign in again to change your methods
        </Button>
      )}
      {message && (
        <p role="status" className="text-body">
          {message}
        </p>
      )}
      {lark?.lark === "choice" && (
        <Button
          variant="primary"
          loading={larkLink.isPending}
          disabled={!methods.fresh}
          onClick={() => larkLink.mutate(lark.pending)}
        >
          Add Lark for {lark.company}
        </Button>
      )}
      {lark?.lark === "verified" && <p role="status">Lark added.</p>}
      {lark && lark.lark !== "choice" && lark.lark !== "verified" && (
        <p role="alert" className="text-body text-danger">
          {lark.lark === "identity_taken" || lark.lark === "conflict"
            ? errors.identity_taken
            : "Lark sign-in stopped. Add the method again."}
        </p>
      )}
      {error && (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      )}
      {selection && (
        <MethodDialog
          selection={selection}
          methods={methods}
          onAdd={change.mutate}
          onRemove={change.mutate}
          close={() => setSelection(undefined)}
          pending={change.isPending}
        />
      )}
    </>
  );
}
