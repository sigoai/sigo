import { DESKTOP_DOWNLOAD_URL } from "@sigo/accounts/contract";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useEffectEvent, type ReactNode } from "react";

import { Button, buttonVariants, cn, EmptyPage } from "../../ui/index.ts";
import { BotChatLoading } from "../bots/bot-chat-gate.tsx";
import { computerLink } from "../environment/computer-links.ts";
import { botsHomeLink } from "./navigation/use-place-pages.ts";
import { useBotsHomeState } from "./use-bots-home.ts";

const primaryLink = cn(buttonVariants({ variant: "primary" }), "no-underline");

/**
 * Home (`/`, decision 0227). It leads on to a Bot at once, and only stays where there is none to open: then it says why
 * and what to do (DeskNavigation `place=bots, state=noComputer`).
 */
export function BotsHomePage({ name }: { /** Whose account it is. */ name: string }) {
  const { home, retry } = useBotsHomeState();
  const navigate = useNavigate();
  // Settings lie over any page, and a link to them stays a link to them.
  const settings = useSearch({ strict: false, select: (search) => search.settings });
  const leave = useEffectEvent(() => {
    const link = botsHomeLink(home);
    void navigate({ ...link, search: settings ? { settings } : {}, replace: true });
  });
  const target = home.kind === "open" ? `${home.environmentId}/${home.botId ?? ""}` : undefined;
  useEffect(() => {
    if (target) leave();
  }, [target]);

  switch (home.kind) {
    case "open":
    case "loading":
      return (
        <Page>
          <BotChatLoading />
        </Page>
      );
    case "noComputer":
      return (
        <Page>
          <EmptyPage
            art="computer"
            title="Your Bots work on your computer"
            detail={`Install Sigo on your Mac and sign in there as ${name}. It shows up here by itself.`}
          >
            <a href={DESKTOP_DOWNLOAD_URL} className={primaryLink}>
              Download for Mac
            </a>
          </EmptyPage>
        </Page>
      );
    case "locked": {
      const { computer } = home;
      return (
        <Page>
          <EmptyPage
            art="computer"
            title="Your Bots work on your computer"
            detail={`Open ${computer?.name ?? "a computer"} to see its Bots. It asks there whether to let this browser in.`}
          >
            {computer ? (
              <Link {...computerLink(computer.id)} className={primaryLink}>
                Open {computer.name}
              </Link>
            ) : (
              <MyComputersLink />
            )}
          </EmptyPage>
        </Page>
      );
    }
    case "away":
      return (
        <Page>
          <EmptyPage
            art="computer"
            title="Your Bots are out of reach"
            detail="They show up here when their computer is online again."
          >
            <MyComputersLink />
          </EmptyPage>
        </Page>
      );
    case "failed":
      return (
        <Page>
          <EmptyPage
            title="Could not load your Bots"
            detail="Check your network, then try again."
            alert
          >
            <Button onClick={retry}>Try again</Button>
          </EmptyPage>
        </Page>
      );
  }
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div data-slot="bots-home" className="workbench-cover text-fg">
      {children}
    </div>
  );
}

function MyComputersLink() {
  return (
    <Link to="/computers" search={{}} className={primaryLink}>
      My computers
    </Link>
  );
}
