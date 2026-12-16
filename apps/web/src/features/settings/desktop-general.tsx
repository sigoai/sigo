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
import { LocalCoreRow } from "../desktop/desktop-core.tsx";
import { desktopLoginItemSchema, type DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useLocalCore } from "../environment/use-local-environment.ts";
import {
  DesktopComputerStatus,
  RemoveSigoRow,
  useSigoRemovable,
} from "./desktop-computer-status.tsx";
import { DesktopUpdatesSection } from "./desktop-updates.tsx";

// "General" settings page (DeskSettingsGeneral, decision 0143): Startup, Updates, This computer, then Advanced
// (Local core, Remove Sigo). The local browser has no Host, so it shows only This computer and Local core.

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

export function DesktopGeneral() {
  const desktop = useDesktopBridge();
  const core = useLocalCore().data;
  const removable = useSigoRemovable();
  return (
    <>
      {desktop && <LoginItemSection />}
      {desktop?.updates && <DesktopUpdatesSection />}
      <DesktopComputerStatus />
      {(core || removable) && (
        <SettingsSection title="Advanced">
          <SettingsGroup>
            <LocalCoreRow />
            <RemoveSigoRow />
          </SettingsGroup>
        </SettingsSection>
      )}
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
            label="Start in the background at login"
            description="Keeps this computer online for your phone, with no window open"
          >
            <Switch
              size="md"
              aria-label="Start in the background at login"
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
