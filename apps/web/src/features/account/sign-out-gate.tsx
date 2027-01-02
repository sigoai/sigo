import { clearServiceAccountQueries } from "@sigo/accounts/headless";
import { signOutDeletes } from "@sigo/bots/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  COMPACT_CONFIRM_CLASS,
} from "../../ui/index.ts";
import { countKeptMessages } from "../bots/bot-outgoing-storage.ts";
import { signedOutState } from "./account-session.ts";
import { selectedService } from "./service-choice.ts";
import {
  beginSignOut,
  finishSignOut,
  pendingSignOut,
  SignOutContext,
  signOutKey,
} from "./sign-out.ts";

type Request = {
  service: URL;
  after?: (unreached: readonly string[]) => void | Promise<void>;
};

/** Keep account routes unmounted from the first render until sign-out and navigation finish. */
export function SignOutGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const origin = selectedService(useSearch({ from: "__root__" }))?.origin;
  const [request, setRequest] = useState<Request | undefined>(() => {
    if (!origin) return;
    const service = new URL(origin);
    if (pendingSignOut(service)) return { service };
  });
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState<{ readonly next: Request; readonly deletes: string }>();

  useEffect(() => {
    if (!origin) return;
    const service = new URL(origin);
    function resume() {
      if (pendingSignOut(service)) setRequest((current) => current ?? { service });
    }
    function onStorage(event: StorageEvent) {
      if (event.key === signOutKey(service) && event.newValue !== null) {
        setRequest((current) => current ?? { service });
      }
    }
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", resume);
    // Cover a change between the first render and subscribing.
    queueMicrotask(resume);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", resume);
    };
  }, [origin]);

  useEffect(() => {
    if (!request || failed) return;
    let active = true;
    const { service, after } = request;
    async function complete() {
      const unreached = await finishSignOut(service);
      if (!active) return;
      await clearServiceAccountQueries(queryClient, service.origin);
      if (after) await after(unreached);
      else {
        await navigate({
          to: "/login",
          search: { service: service.origin },
          state: signedOutState(unreached),
          replace: true,
        });
      }
      if (active) setRequest(undefined);
    }
    void complete().catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [request, failed, queryClient, navigate]);

  function start(next: Request) {
    setRequest(next);
    try {
      beginSignOut(next.service);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  /** Asks first when words that nobody else has would be deleted. */
  function ask(next: Request) {
    const deletes = signOutDeletes(countKeptMessages(next.service.origin), "this browser");
    if (deletes === undefined) start(next);
    else setAsked({ next, deletes });
  }

  if (!request) {
    return (
      <SignOutContext value={(service, after) => ask({ service, after })}>
        {children}
        <AlertDialog open={asked !== undefined} onOpenChange={() => setAsked(undefined)}>
          <AlertDialogContent className={COMPACT_CONFIRM_CLASS.content}>
            <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
              <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>Sign out?</AlertDialogTitle>
              <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
                {asked?.deletes}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
              <AlertDialogCancel className="bg-fill-strong font-medium">Cancel</AlertDialogCancel>
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  setAsked(undefined);
                  if (asked) start(asked.next);
                }}
              >
                Sign out
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SignOutContext>
    );
  }

  return (
    <main data-layout="sign-in" className="flex w-full flex-col gap-4">
      {failed ? (
        <>
          <Alert variant="destructive">
            <AlertDescription>Could not sign out. Try again.</AlertDescription>
          </Alert>
          <Button type="button" onClick={() => start(request)}>
            Retry
          </Button>
        </>
      ) : (
        <h1 role="status" className="text-center">
          Signing out...
        </h1>
      )}
    </main>
  );
}
