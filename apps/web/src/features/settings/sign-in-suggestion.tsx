import type { AccountProvider, SignInMethodsList } from "@sigo/accounts/contract";
import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../../ui/index.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { clearRefusedProvider, readRefusedProvider } from "../account/refused-provider.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import { settingsLink } from "./settings-links.ts";
import { addMethod, useMethods } from "./sign-in-methods-api.ts";

const dismissed = createPersistedStore({
  key: { name: "sigo:sign-in-suggestion", medium: "localStorage", retention: "device" },
  schema: z.record(z.string(), z.literal(true)),
  defaultValue: {},
  storage: localPreferenceStorage,
  register: true,
});

export function recommendation(company?: string) {
  return (
    "Keep access to your account if you leave " +
    (company ?? "your company") +
    " or lose your Lark account."
  );
}

export function SignInSuggestion({ service }: { service?: URL }) {
  const scope = useAccountScope();
  const selected = service ?? scope.service;
  return selected && <Suggestion service={selected} />;
}

const NAMES = { github: "GitHub", google: "Google", apple: "Apple", lark: "Lark" } as const;

/** Asked once after signing in, when the provider chosen first was new to this account (ADR-0130). */
function AddRefusedProvider({
  service,
  provider,
  methods,
  close,
}: {
  service: URL;
  provider: AccountProvider;
  methods: SignInMethodsList["methods"];
  close: () => void;
}) {
  const add = useMutation({
    mutationFn: () => {
      // The browser leaves for the provider. Coming back without its consent does not ask again.
      clearRefusedProvider(service);
      return addMethod(service, provider);
    },
    retry: false,
  });
  const name = NAMES[provider];
  const ways = [...new Set(methods.map((method) => NAMES[method.provider])), name].join(" or ");
  return (
    <Dialog
      open
      closeOnRouteChange={false}
      onOpenChange={(open) => {
        if (!open && !add.isPending) close();
      }}
    >
      <DialogContent>
        <DialogTitle>Add {name} to your account?</DialogTitle>
        <DialogDescription>Next time you can sign in with {ways}.</DialogDescription>
        {add.isError && (
          <p role="alert" className="text-body text-danger">
            Check your connection and try again.
          </p>
        )}
        <DialogFooter>
          <Button variant="secondary" disabled={add.isPending} onClick={close}>
            Not now
          </Button>
          <Button variant="primary" loading={add.isPending} onClick={() => add.mutate()}>
            Add {name}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Suggestion({ service }: { service: URL }) {
  const { query, account } = useMethods(service, true);
  const navigate = useNavigate();
  const [skipped, setSkipped] = useState(false);
  const [refused, setRefused] = useState(() => readRefusedProvider(service));
  const methods = query.data;
  const ending = methods?.ending ?? [];
  const key = JSON.stringify([service.origin, account, methods?.methods[0]?.id]);
  const seen = useStore(dismissed, (entries) => entries[key]);
  if (!account || !methods || skipped) return null;
  if (ending.length)
    return (
      <Dialog
        open
        closeOnRouteChange={false}
        onOpenChange={(open) => {
          if (!open) setSkipped(true);
        }}
      >
        <DialogContent>
          <DialogTitle>Add another way to sign in</DialogTitle>
          <DialogDescription>
            {ending.map(({ name, removeAt }) => (
              <span key={name + removeAt} className="block">
                Lark sign-in for {name} ends on {new Date(removeAt).toLocaleString()}. Add another
                method before then to keep access to your account.
              </span>
            ))}
          </DialogDescription>
          <DialogFooter>
            <Button onClick={() => setSkipped(true)}>Later</Button>
            <Button variant="primary" onClick={() => void navigate(settingsLink("methods", true))}>
              Sign-in methods
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  if (refused && methods.fresh && methods.available.includes(refused))
    return (
      <AddRefusedProvider
        service={service}
        provider={refused}
        methods={methods.methods}
        close={() => {
          clearRefusedProvider(service);
          setRefused(undefined);
        }}
      />
    );
  // Only removing a Lark app can leave an account without a method, or with Lark alone.
  if (
    !methods.larkAddress ||
    methods.methods.length > 1 ||
    (methods.methods.length === 1 && methods.methods[0]?.provider !== "lark")
  )
    return null;
  if (seen) return null;
  function dismiss() {
    setSkipped(true);
    try {
      dismissed.rehydrate();
      dismissed.setState({ ...dismissed.getState(), [key]: true });
    } catch {
      // The in-memory dismissal lasts until the next page load.
    }
  }
  return (
    <Dialog
      open
      closeOnRouteChange={false}
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent>
        <DialogTitle>
          {methods.methods.length ? "Add another way to sign in" : "Add a way to sign in"}
        </DialogTitle>
        <DialogDescription>
          {methods.methods.length
            ? recommendation(methods.methods[0]?.company)
            : "Add a sign-in method to keep access to your account."}
        </DialogDescription>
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
