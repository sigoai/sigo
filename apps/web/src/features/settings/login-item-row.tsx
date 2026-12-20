import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId } from "react";

import { SettingsRow, Switch } from "../../ui/index.ts";
import { desktopLoginItemSchema, type DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";

// "Start at login" closes This computer (DeskComputerService, decision 0158): starting in the background at login is the
// same idea as staying online. Desktop only; the local browser has no login item.

const loginItemKey = ["desktop-login-item"] as const;

async function readLoginItem(desktop: DesktopWorkbench | undefined) {
  const state = desktopLoginItemSchema.safeParse(await desktop?.loginItem.state());
  if (!state.success) throw new Error("Invalid login item state.");
  return state.data;
}

/** Launch-at-login state; refetches when sign-in, sign-out or removing Sigo makes the main process change it. */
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

/** The row's second line says what it does; a read or save error replaces it. */
export function LoginItemRow() {
  const id = useId();
  const loginItem = useLoginItem();
  const setLoginItem = useSetLoginItem();
  const error = loginItem.isError
    ? "Couldn't read whether Sigo starts at login"
    : setLoginItem.isError
      ? "Couldn't change this setting. Try again"
      : undefined;
  return (
    <SettingsRow
      label="Start at login"
      htmlFor={id}
      description={
        error ? (
          <span role="alert" className="text-danger">
            {error}
          </span>
        ) : (
          "Starts in the background when you log in, with no window"
        )
      }
    >
      {loginItem.data && (
        <Switch
          id={id}
          size="md"
          checked={loginItem.data.openAtLogin}
          disabled={setLoginItem.isPending}
          onCheckedChange={(checked) => setLoginItem.mutate(checked)}
        />
      )}
    </SettingsRow>
  );
}
