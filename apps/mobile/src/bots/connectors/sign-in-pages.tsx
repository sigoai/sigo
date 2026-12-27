// Signing in again from the phone (board IOSConnectors `waiting`, `cancelled`, `signInFailed`, `code*`, `token`).
import {
  atStart,
  connectorErrorText,
  type BotConnectionRow,
  type BrowserSignInPhase,
  type DeviceSignIn,
  type SignInProblem,
} from "@sigo/connectors/headless";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert, Text, TextInput, View } from "react-native";

import { useMobilePlatform } from "../../platform/theme/themeState.ts";
import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Button, Skeleton } from "../../ui/index.ts";
import { Help, PageActions, RowButton, SheetPage, type ConnectorsPlace } from "./sheet-parts.tsx";
import { openServicePage } from "./sign-in-browser.ts";

/** The account to sign in with, inside a sentence. A server that was added by URL has only its address. */
function sameAccount({ connection }: BotConnectionRow): string {
  return connection.kind === "catalog" && connection.externalAccountLabel
    ? `as ${connection.externalAccountLabel}`
    : "with the same account";
}

export interface BrowserPageProps {
  readonly place: ConnectorsPlace;
  readonly row: BotConnectionRow;
  readonly phase: BrowserSignInPhase;
  /** Opens the page again, or starts over after it ended. */
  readonly onReopen: () => void;
  /** Only where a token is another way in. */
  readonly onUseToken?: (() => void) | undefined;
  readonly onCancel: () => void;
  readonly onClose: () => void;
}

/** The page of the service lies over this one, so it is read when that was closed or left. */
export function BrowserPage({
  place,
  row,
  phase,
  onReopen,
  onUseToken,
  onCancel,
  onClose,
}: BrowserPageProps) {
  const { name } = row;
  if (phase.kind === "ended") {
    const { kind } = phase.problem;
    return (
      <SheetPage
        title={`${name} is not connected`}
        lead={endedBecause(phase.problem, name, place)}
        status
        onClose={onClose}
      >
        <PageActions>
          {kind === "needsToken" && onUseToken ? (
            <Button full variant="primary" testID="connector-use-token" onPress={onUseToken}>
              Paste a token
            </Button>
          ) : (
            <Button full variant="primary" testID="connector-reopen" onPress={onReopen}>
              Try again
            </Button>
          )}
          {kind === "unsupported" && onUseToken && (
            <Button full variant="ghost" testID="connector-use-token" onPress={onUseToken}>
              Use a token instead
            </Button>
          )}
        </PageActions>
      </SheetPage>
    );
  }
  if (phase.kind === "saving")
    return (
      <SheetPage title={`Reconnect ${name}`} lead="You are signed in." status onClose={onClose}>
        <Help>{`Saving it on ${place.computerName}…`}</Help>
      </SheetPage>
    );
  return (
    <SheetPage
      title={`Reconnect ${name}`}
      lead={`Sign in ${sameAccount(row)} again in your browser. Sigo goes on by itself.`}
      onClose={onClose}
    >
      <Help>{`Waiting for ${name}…`}</Help>
      <PageActions>
        <Button
          full
          variant="secondary"
          disabled={phase.kind === "starting"}
          testID="connector-reopen"
          onPress={onReopen}
        >
          {`Open ${name} again`}
        </Button>
        <Button full variant="ghost" testID="connector-cancel" onPress={onCancel}>
          Cancel
        </Button>
      </PageActions>
    </SheetPage>
  );
}

function endedBecause(problem: SignInProblem, name: string, place: ConnectorsPlace): string {
  switch (problem.kind) {
    case "cancelled":
      return "The sign-in was cancelled. Nothing was changed.";
    case "refused":
      return `${name} did not finish the sign-in. Nothing was changed.`;
    case "explained":
    case "unsupported":
    case "needsToken":
      return problem.text;
    case "offline":
      if (problem.unsure)
        return `${atStart(place.computerName)} did not reply, so the sign-in may have been saved. Look at Connectors before you try again.`;
      return `${atStart(place.computerName)} did not answer. Nothing was changed. Wake it, then try again.`;
  }
}

export interface CodePageProps {
  readonly place: ConnectorsPlace;
  readonly name: string;
  readonly signIn: DeviceSignIn;
  /** The page where the owner chooses repositories. */
  readonly accessUrl?: string | undefined;
  readonly onUseToken?: (() => void) | undefined;
  readonly onCancel: () => void;
  readonly onClose: () => void;
}

/** Signing in with a code that is entered on the page of the service. The button copies it first. */
export function CodePage({
  place,
  name,
  signIn: { phase, restart, skipChoice },
  accessUrl,
  onUseToken,
  onCancel,
  onClose,
}: CodePageProps) {
  /** The code whose page was opened. A new code starts over. */
  const [opened, setOpened] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const page = { title: `Reconnect ${name}`, onClose };
  const token = onUseToken && (
    <Button full variant="ghost" testID="connector-use-token" onPress={onUseToken}>
      Use a token instead
    </Button>
  );

  switch (phase.kind) {
    case "starting":
    case "done":
      return (
        <SheetPage {...page} lead={`Enter this code on ${name}.`}>
          <CodeWell>
            <Skeleton className="h-10 w-48 rounded-lg" />
          </CodeWell>
          <PageActions>
            <Button full variant="primary" disabled>
              {`Copy and open ${name}`}
            </Button>
          </PageActions>
        </SheetPage>
      );
    case "choosing": {
      const account = phase.connection.externalAccountLabel;
      const choose = () => {
        if (accessUrl !== undefined) void openServicePage(accessUrl);
        setChoosing(true);
      };
      return (
        <SheetPage
          title={`Choose repositories on ${name}`}
          lead={`You are signed in${account && ` as ${account}`}, but ${place.botName} can see only public repositories. Install Sigo’s app on ${name} and choose more. Sigo goes on by itself.`}
          status
          onClose={onClose}
        >
          {choosing && <Help>{`Waiting for ${name}…`}</Help>}
          <PageActions>
            <Button full variant={choosing ? "secondary" : "primary"} onPress={choose}>
              {choosing ? `Open ${name} again` : "Choose repositories"}
            </Button>
            <Button full variant="ghost" onPress={skipChoice}>
              Not now
            </Button>
          </PageActions>
        </SheetPage>
      );
    }
    case "ended":
      return (
        <SheetPage
          title={`${name} is not connected`}
          lead={connectorErrorText(
            phase.error,
            `${atStart(place.computerName)} did not answer. Nothing was changed. Wake it, then try again.`,
          )}
          status
          onClose={onClose}
        >
          <PageActions>
            <Button full variant="primary" testID="connector-new-code" onPress={restart}>
              Try again
            </Button>
            {token}
          </PageActions>
        </SheetPage>
      );
    case "expired":
      return (
        <SheetPage {...page} lead="The code was not entered in time. Nothing was changed." status>
          <CodeWell>
            <Code value={phase.code.userCode} old />
          </CodeWell>
          <PageActions>
            <Button full variant="primary" testID="connector-new-code" onPress={restart}>
              Get a new code
            </Button>
            {token}
          </PageActions>
        </SheetPage>
      );
    case "code": {
      const { userCode, verificationUrl, minutes } = phase.code;
      const waiting = opened === userCode;
      const open = () => {
        setOpened(userCode);
        void openServicePage(verificationUrl);
      };
      return (
        <SheetPage
          {...page}
          lead={`Enter this code on ${name}.${waiting ? " Sigo goes on by itself." : ""}`}
        >
          <CodeWell>
            <Code value={userCode} />
          </CodeWell>
          <Help>
            {waiting
              ? `Waiting for ${name}…`
              : `The code works for ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`}
          </Help>
          <PageActions>
            {waiting ? (
              <>
                <Button full variant="secondary" testID="connector-open-code" onPress={open}>
                  {`Open ${name} again`}
                </Button>
                <Button full variant="ghost" testID="connector-cancel" onPress={onCancel}>
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <Button
                  full
                  variant="primary"
                  testID="connector-open-code"
                  onPress={() => void copyCode(userCode).then(open)}
                >
                  {`Copy and open ${name}`}
                </Button>
                {token}
              </>
            )}
          </PageActions>
        </SheetPage>
      );
    }
  }
}

/** The page opens in any case: the code can be typed there. */
async function copyCode(code: string): Promise<void> {
  try {
    await Clipboard.setStringAsync(code);
  } catch {
    Alert.alert("Could not copy the code", `Type it on the page instead: ${code}`);
  }
}

function CodeWell({ children }: { readonly children: React.ReactNode }) {
  const android = useMobilePlatform() === "android";
  return (
    <View
      className={`-mx-1 mt-5 min-h-[92px] items-center justify-center bg-fill-faint px-3 ${android ? "rounded-[24px]" : "rounded-[26px]"}`}
    >
      {children}
    </View>
  );
}

function Code({ value, old = false }: { readonly value: string; readonly old?: boolean }) {
  return (
    <Text
      selectable
      testID="connector-code"
      accessibilityLabel={`${old ? "Expired code" : "Code"} ${value}`}
      className={`text-display font-mono-semibold ${old ? "text-fg-disabled line-through" : "text-fg"}`}
    >
      {value}
    </Text>
  );
}

export interface TokenPageProps {
  readonly place: ConnectorsPlace;
  readonly name: string;
  readonly lead: string;
  readonly pending?: boolean | undefined;
  /** Why the last token was not saved. */
  readonly problem?: string | undefined;
  readonly onConnect: (token: string) => void;
  readonly onCancel: () => void;
  readonly onClose: () => void;
}

export function TokenPage({
  place,
  name,
  lead,
  pending = false,
  problem,
  onConnect,
  onCancel,
  onClose,
}: TokenPageProps) {
  const colors = useThemeColors();
  const [token, setToken] = useState("");
  const typed = token.trim();
  const connect = () => {
    if (typed && !pending) onConnect(typed);
  };
  return (
    <SheetPage title={`Reconnect ${name}`} lead={lead} onBack={onCancel} onClose={onClose}>
      <Text className="px-1 pb-1.5 pt-[18px] text-body font-medium text-fg-muted">Token</Text>
      <View className="min-h-[56px] flex-row items-center gap-2 rounded-[16px] bg-fill-faint pl-[18px] pr-1.5">
        <TextInput
          testID="connector-token"
          accessibilityLabel="Token"
          value={token}
          onChangeText={setToken}
          secureTextEntry
          editable={!pending}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          placeholder="Paste your token"
          placeholderTextColor={colors.fgMuted}
          returnKeyType="done"
          onSubmitEditing={connect}
          className="min-w-0 flex-1 py-3 text-title text-fg"
        />
        {!typed && (
          <RowButton
            label="Paste"
            accessibilityLabel="Paste token"
            testID="connector-paste-token"
            onPress={() => void readToken().then((text) => text && setToken(text))}
          />
        )}
      </View>
      <Help trouble={problem}>
        {`It stays on ${place.computerName}. What the token may see, ${place.botName} may see.`}
      </Help>
      <PageActions>
        <Button
          full
          variant="primary"
          disabled={!typed}
          loading={pending}
          testID="connector-connect-token"
          onPress={connect}
        >
          Reconnect
        </Button>
      </PageActions>
    </SheetPage>
  );
}

async function readToken(): Promise<string> {
  try {
    const text = await Clipboard.getStringAsync();
    if (!text.trim()) Alert.alert("Nothing to paste", "Copy the token first.");
    return text;
  } catch {
    Alert.alert("Could not read the clipboard", "Paste into the field instead.");
    return "";
  }
}
