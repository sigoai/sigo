import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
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
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import { settingsLink } from "./settings-links.ts";
import { useMethods } from "./sign-in-methods-api.ts";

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

function Suggestion({ service }: { service: URL }) {
  const { query, account } = useMethods(service, true);
  const navigate = useNavigate();
  const [skipped, setSkipped] = useState(false);
  const methods = query.data;
  const ending = methods?.ending ?? [];
  const key = JSON.stringify([service.origin, account, methods?.methods[0]?.id]);
  const seen = useStore(dismissed, (entries) => entries[key]);
  if (!account || !methods || skipped) return null;
  if (ending.length)
    return (
      <Dialog
        open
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
  if (
    (!methods.available.length && !methods.lark.length && !methods.larkAddress) ||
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
