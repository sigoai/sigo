import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import { Button, toast } from "../../ui/index.ts";
import { takeHashFragment } from "../account/page-location.ts";
import { selectedService } from "../account/service-choice.ts";
import { botLink } from "../bots/bot-links.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import {
  retrySignIn,
  signedInText,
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

/** The Bot that the sign-in was started from. */
function botOf({ environmentId, botId, service }: ConnectorSignIn) {
  return { ...botLink(environmentId, botId), search: { service }, replace: true };
}

/** Completes the sign-in once, however often the page asks. */
function completeOnce(returned: NonNullable<ReturnType<typeof takeReturnedSignIn>>) {
  let result: ReturnType<typeof returned.complete> | undefined;
  return () => (result ??= returned.complete(signInClient(returned.signIn)));
}

/**
 * Where the browser comes back to after the sign-in to a connector (`/oauth/callback`, ADR-0107).
 * The account service puts the answer into the fragment; this page hands it to the computer over its
 * Secure channel and goes back to the Bot, or says why the connector is not connected.
 */
export function OAuthCallbackPage() {
  const navigate = useNavigate();
  const [returned] = useState(() => {
    const taken = takeReturnedSignIn(takeHashFragment());
    return taken && { signIn: taken.signIn, complete: completeOnce(taken) };
  });
  const [problem, setProblem] = useState<string>();
  const again = useMutation({
    mutationFn: async (signIn: ConnectorSignIn) => retrySignIn(signInClient(signIn), signIn, false),
    onSuccess: (answer, signIn) => {
      // The server asks for no sign-in any more.
      if (answer?.outcome === "added") void navigate(botOf(signIn));
    },
    onError: (error) => setProblem(signInProblem(error)),
  });

  useEffect(() => {
    if (!returned) return;
    let left = false;
    const { signIn, complete } = returned;
    void complete().then(
      ({ connection }) => {
        if (left) return;
        toast.success(signedInText(connection));
        void navigate(botOf(signIn));
      },
      (error: unknown) => {
        if (!left) setProblem(signInProblem(error));
      },
    );
    return () => {
      left = true;
    };
  }, [navigate, returned]);

  if (!returned) {
    return (
      <CallbackMessage
        title="This sign-in has ended"
        text="It was not started in this tab, or it is already done. Connect again from the settings of your Bot."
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
      <Button type="button" variant="ghost" onClick={() => void navigate(botOf(signIn))}>
        Back to the Bot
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
