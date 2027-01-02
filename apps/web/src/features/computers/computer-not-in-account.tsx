import { useLocation, useNavigate } from "@tanstack/react-router";

import { Alert, AlertDescription, Button } from "../../ui/index.ts";
import {
  saveReturnPath,
  signedOutState,
  useBrowserAccountSession,
} from "../account/account-session.ts";
import { useSignOut } from "../account/sign-out.ts";
import { DevicesLink, PlaceUnavailable } from "./place-unavailable.tsx";

/**
 * The account does not list the computer. The page does not say whether it left the account or belongs
 * to another one, because only its owner may know that it exists.
 */
export function ComputerNotInAccount({ service }: { service: URL }) {
  const navigate = useNavigate();
  const returnPath = useLocation({ select: (location) => location.pathname + location.searchStr });
  const email = useBrowserAccountSession(service).data?.user.email;
  const switchAccount = useSignOut(service, (unreached) =>
    navigate({
      to: "/login",
      search: { redirect: returnPath },
      state: signedOutState(unreached),
      replace: true,
    }),
  );
  return (
    <PlaceUnavailable
      heading="This computer is not in your account"
      detail={
        <>
          {email ? `You are signed in as ${email}. ` : ""}
          The computer may have been removed, or it may belong to another account.
        </>
      }
      notice={
        switchAccount.isError && (
          <Alert variant="destructive">
            <AlertDescription>Could not sign out. Try again.</AlertDescription>
          </Alert>
        )
      }
    >
      <Button
        type="button"
        variant="primary"
        disabled={switchAccount.isPending}
        onClick={() => {
          saveReturnPath(service, returnPath);
          switchAccount.mutate();
        }}
      >
        Switch account
      </Button>
      <DevicesLink />
    </PlaceUnavailable>
  );
}
