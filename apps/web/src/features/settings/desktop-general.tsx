import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  Alert,
  AlertDescription,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
  Switch,
} from "../../ui/index.ts";
import { DesktopCoreCard } from "../desktop/desktop-core.tsx";
import { desktopLoginItemSchema, type DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { DesktopComputerStatus } from "./desktop-computer-status.tsx";
import { DesktopUpdatesSection } from "./desktop-updates.tsx";

// "General" settings page (desktop and local browser). No dedicated board (DeskAppearance nav includes "General"):
// reuses Settings section headings and the switch row styling from "Require approval for new devices".

const loginItemKey = ["desktop-login-item"] as const;

async function readLoginItem(desktop: DesktopWorkbench | undefined) {
  const state = desktopLoginItemSchema.safeParse(await desktop?.loginItem.state());
  if (!state.success) throw new Error("Invalid login item state.");
  return state.data;
}

/** Launch-at-login toggle; refetches when sign-in or sign-out causes the main process to update it automatically. */
function useLoginItem() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      desktop?.onLoginItemChange(() => {
        void queryClient.invalidateQueries({ queryKey: loginItemKey });
      }),
    [desktop, queryClient],
  );
  return useQuery({
    queryKey: loginItemKey,
    queryFn: () => readLoginItem(desktop),
    enabled: Boolean(desktop),
    retry: false,
  });
}

function useSetLoginItem() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (openAtLogin: boolean) => {
      const state = desktopLoginItemSchema.safeParse(await desktop?.loginItem.set(openAtLogin));
      if (!state.success) throw new Error("Invalid login item state.");
      return state.data;
    },
    onSuccess: (state) => queryClient.setQueryData(loginItemKey, state),
    onSettled: () => queryClient.invalidateQueries({ queryKey: loginItemKey }),
  });
}

/**
 * "General" page: launch Sigo in the background at login (desktop only), Host daemon status, and local core.
 * Local browser has no Host so the launch-at-login toggle is omitted.
 */
export function DesktopGeneral() {
  const desktop = useDesktopBridge();
  return (
    <>
      {desktop && <LoginItemSection />}
      {desktop?.updates && <DesktopUpdatesSection />}
      <DesktopComputerStatus />
      <DesktopCoreCard />
    </>
  );
}

function LoginItemSection() {
  const loginItem = useLoginItem();
  const setLoginItem = useSetLoginItem();
  return (
    <SettingsSection title="Startup">
      {loginItem.isPending && <Skeleton className="h-15.5 w-full" />}
      {loginItem.isError && (
        <Alert variant="destructive">
          <AlertDescription>Could not read launch-at-login setting.</AlertDescription>
        </Alert>
      )}
      {loginItem.data && (
        <SettingsGroup>
          <SettingsRow
            label="Start Sigo in the background at login"
            description="Starts without opening a window so this computer stays online for your phone. Enabled by default after signing in."
          >
            <Switch
              size="md"
              aria-label="Start Sigo in the background at login"
              checked={loginItem.data.openAtLogin}
              disabled={setLoginItem.isPending}
              onCheckedChange={(checked) => setLoginItem.mutate(checked)}
            />
          </SettingsRow>
        </SettingsGroup>
      )}
      {setLoginItem.isError && (
        <Alert variant="destructive">
          <AlertDescription>Failed to update setting. Please try again.</AlertDescription>
        </Alert>
      )}
    </SettingsSection>
  );
}
