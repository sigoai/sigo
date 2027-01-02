import { useEffect, useState } from "react";
import { AppState } from "react-native";

/** Whether Sigo is the app on the screen. It can go on for a moment after the person left it. */
export function useForeground(): boolean {
  const [foreground, setForeground] = useState(
    () => AppState.currentState !== "background" && AppState.currentState !== "inactive",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setForeground(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  return foreground;
}
