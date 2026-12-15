import type {
  CreatedPersonalAccessToken,
  PersonalAccessTokenSummary,
} from "@sigo/accounts/contract";
import type { ReactNode } from "react";

import {
  CreatedTokenDialog,
  CreateTokenDialog,
  RevokeTokenDialog,
} from "../../features/access-tokens/access-token-dialogs.tsx";
import {
  AccessTokenList,
  AccessTokensEmpty,
  AccessTokensError,
  AccessTokensIntro,
  AccessTokensLoading,
} from "../../features/access-tokens/access-token-list.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_NOW } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

// Settings -> Personal access tokens (board DeskAccessTokens, decisions 0100 and 0143): the list with every expiry
// treatment, the empty, loading and error states, and each stacked dialog. These are feature views, not UI library exports, so `covers` stays empty.

const NOW = GALLERY_NOW.getTime();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const noop = () => undefined;

function token(
  id: string,
  name: string,
  prefix: string,
  times: Pick<PersonalAccessTokenSummary, "createdAt" | "lastUsedAt" | "expiresAt">,
): PersonalAccessTokenSummary {
  return { id, name, displayPrefix: `sigo_pat_${prefix}`, ...times };
}

const TOKENS: readonly PersonalAccessTokenSummary[] = [
  token("t1", "GitHub Actions deploy", "Ab3x", {
    createdAt: NOW - 8 * DAY,
    lastUsedAt: NOW - 2 * HOUR,
    expiresAt: NOW + 82 * DAY,
  }),
  token("t2", "staging agent", "Q7mK", {
    createdAt: NOW - 48 * DAY,
    lastUsedAt: NOW - 5 * 60 * 1000,
    expiresAt: null,
  }),
  token("t3", "nightly backup", "r2Vd", {
    createdAt: NOW - 68 * DAY,
    lastUsedAt: NOW - 30 * HOUR,
    expiresAt: NOW + 3 * DAY,
  }),
  token("t4", "vps-tokyo setup", "Lp9e", {
    createdAt: NOW - DAY,
    lastUsedAt: null,
    expiresAt: NOW + 29 * DAY,
  }),
  token("t5", "old laptop CI", "9fTz", {
    createdAt: NOW - 82 * DAY,
    lastUsedAt: NOW - 9 * DAY,
    expiresAt: NOW - 9 * DAY,
  }),
];

// Assembled from parts so the source never holds a contiguous token the secret scanner would flag.
const CREATED: CreatedPersonalAccessToken = {
  id: "t6",
  name: "GitHub Actions deploy",
  displayPrefix: "sigo_pat_Ab3x",
  createdAt: NOW,
  expiresAt: NOW + 90 * DAY,
  token: ["sigo", "pat", "Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j0eXq2B"].join("_"),
};

function Page({ children }: { children: ReactNode }) {
  return <div className="flex w-full max-w-180 flex-col gap-5.5">{children}</div>;
}

function AccessTokensGallery() {
  return (
    <>
      <GalleryState title="List" code="AccessTokenList">
        <Page>
          <AccessTokensIntro />
          <AccessTokenList
            tokens={TOKENS}
            now={NOW}
            pending={false}
            onCreate={noop}
            onRevoke={noop}
          />
        </Page>
      </GalleryState>
      <GalleryState title="Empty" code="AccessTokensEmpty">
        <Page>
          <AccessTokensIntro />
          <AccessTokensEmpty onCreate={noop} />
        </Page>
      </GalleryState>
      <GalleryState title="Loading" code="AccessTokensLoading">
        <Page>
          <AccessTokensIntro />
          <AccessTokensLoading />
        </Page>
      </GalleryState>
      <GalleryState title="Error" code="AccessTokensError">
        <Page>
          <AccessTokensIntro />
          <AccessTokensError onRetry={noop} />
        </Page>
      </GalleryState>
    </>
  );
}

export const accessTokenEntries = {
  "access-tokens": { covers: [], render: AccessTokensGallery },
  "access-token-create": {
    covers: [],
    render: () => (
      <CreateTokenDialog
        open
        now={NOW}
        pending={false}
        failure={undefined}
        initialName="GitHub Actions deploy"
        onCreate={noop}
        onOpenChange={noop}
      />
    ),
  },
  "access-token-create-limit": {
    covers: [],
    render: () => (
      <CreateTokenDialog
        open
        now={NOW}
        pending={false}
        failure="limit"
        initialName="GitHub Actions deploy"
        initialExpiration="none"
        onCreate={noop}
        onOpenChange={noop}
      />
    ),
  },
  "access-token-created": {
    covers: [],
    render: () => <CreatedTokenDialog token={CREATED} onCopy={noop} onDone={noop} />,
  },
  "access-token-revoke": {
    covers: [],
    render: () => (
      <RevokeTokenDialog
        name="GitHub Actions deploy"
        pending={false}
        failed={false}
        onRevoke={noop}
        onCancel={noop}
      />
    ),
  },
} satisfies GalleryGroup;
