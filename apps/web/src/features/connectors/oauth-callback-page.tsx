import { requestSignIn } from "@sigo/connectors/headless";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import { Button, toast } from "../../ui/index.ts";
import { closeOwnTab, takeHashFragment } from "../account/page-location.ts";
import { selectedService } from "../account/service-choice.ts";
import { botLink } from "../bots/bot-links.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import {
  leaveForSignIn,
  offerSignInAnswer,
  signedInText,
  signInReturnAddress,
  signInProblem,
  takeReturnedSignIn,
  type ConnectorSignIn,
} from "./connector-sign-in.ts";

function signInClient({ service, environmentId }: ConnectorSignIn) {
  const session = resolveEnvironmentSession({
    service: selectedService({ service }),
    environmentId,
  });
  if (!session) throw new Error("No Service reaches this computer.");
  return session.client.rpc;
}

/** Where the sign-in was started from. */
function startOf({ environmentId, botId, service }: ConnectorSignIn) {
  return botId === undefined
    ? ({ to: "/", search: { service, settings: "connectors" }, replace: true } as const)
    : { ...botLink(environmentId, botId), search: { service }, replace: true };
}

/** Completes the sign-in once, however often the page asks. */
function completeOnce(returned: NonNullable<ReturnType<typeof takeReturnedSignIn>>) {
  let result: ReturnType<typeof returned.complete> | undefined;
  return () => (result ??= returned.complete(signInClient(returned.signIn)));
}

/** A waiting tab answers at once; one that the browser has put to sleep needs a moment. */
const HAND_OVER_MS = 3_000;

/**
 * Where the browser comes back to after the sign-in to a connector (`/oauth/callback`, ADR-0110).
 * The account service puts the answer into the fragment. The tab that started the sign-in waits for
 * it and gets it from here; where the browser had only one tab, this page ends the sign-in itself.
 */
export function OAuthCallbackPage() {
  const [answer] = useState(() => {
    const fragment = takeHashFragment();
    const taken = takeReturnedSignIn(fragment);
    return { fragment, returned: taken && { signIn: taken.signIn, complete: completeOnce(taken) } };
  });
  return answer.returned ? (
    <FinishHere returned={answer.returned} />
  ) : (
    <HandOver fragment={answer.fragment} />
  );
}

function HandOver({ fragment }: { readonly fragment: string }) {
  const navigate = useNavigate();
  const [state, setState] = useState<"offering" | "taken" | "alone">("offering");
  useEffect(() => {
    const stop = offerSignInAnswer(fragment, () => {
      setState("taken");
      closeOwnTab();
    });
    const timer = setTimeout(
      () => setState((now) => (now === "offering" ? "alone" : now)),
      HAND_OVER_MS,
    );
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [fragment]);

  if (state === "offering")
    return <CallbackMessage title="Going back to Sigo" text="This takes a moment." />;
  if (state === "taken")
    return (
      <CallbackMessage
        title="Go back to Sigo"
        text="The sign-in goes on in the tab where you started it. You can close this one."
      />
    );
  return (
    <CallbackMessage
      title="This sign-in has ended"
      text="No tab of Sigo waits for it any more. Nothing was changed. Connect again from the settings of your Bot."
    >
      <Button
        type="button"
        variant="primary"
        onClick={() => void navigate({ to: "/", replace: true })}
      >
        Back to Sigo
      </Button>
    </CallbackMessage>
  );
}

function FinishHere({
  returned,
}: {
  readonly returned: {
    readonly signIn: ConnectorSignIn;
    readonly complete: ReturnType<typeof completeOnce>;
  };
}) {
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string>();
  const again = useMutation({
    async mutationFn(signIn: ConnectorSignIn) {
      const requested = await requestSignIn(
        signInClient(signIn),
        signIn,
        signInReturnAddress(false),
      );
      if (requested.kind === "page") leaveForSignIn(signIn, requested.page);
      else void navigate(startOf(signIn));
    },
    onError: (error) => setProblem(signInProblem(error)),
  });

  useEffect(() => {
    let left = false;
    const { signIn, complete } = returned;
    void complete().then(
      ({ connection }) => {
        if (left) return;
        toast.success(signedInText(connection));
        void navigate(startOf(signIn));
      },
      (error: unknown) => {
        if (!left) setProblem(signInProblem(error));
      },
    );
    return () => {
      left = true;
    };
  }, [navigate, returned]);

  const { signIn } = returned;
  if (problem === undefined) {
    return <CallbackMessage title={`Connecting ${signIn.name}`} text="This takes a moment." />;
  }
  return (
    <CallbackMessage title={`${signIn.name} is not connected`} text={problem} alert>
      <Button
        type="button"
        variant="primary"
        disabled={again.isPending}
        onClick={() => again.mutate(signIn)}
      >
        Try again
      </Button>
      <Button type="button" variant="ghost" onClick={() => void navigate(startOf(signIn))}>
        {signIn.botId === undefined ? "Back to Settings" : "Back to the Bot"}
      </Button>
    </CallbackMessage>
  );
}

function CallbackMessage({
  title,
  text,
  alert = false,
  children,
}: {
  readonly title: string;
  readonly text: string;
  readonly alert?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <main
      aria-label="Connector sign-in"
      className="flex min-h-screen flex-col items-center justify-center gap-3 bg-surface-ground p-6 text-center"
    >
      <h1 className="m-0 text-title font-semibold text-fg">{title}</h1>
      <p role={alert ? "alert" : "status"} className="m-0 max-w-120 text-body text-fg-muted">
        {text}
      </p>
      {children && <div className="flex flex-wrap justify-center gap-2">{children}</div>}
    </main>
  );
}
