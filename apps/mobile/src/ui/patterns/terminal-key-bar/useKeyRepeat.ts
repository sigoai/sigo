import { useEffect, useRef } from "react";
import { AppState } from "react-native";

const REPEAT_INTERVAL = 70;

/** Hold-to-repeat for terminal keys: one key at a time, stopped by release, unmount, or leaving the foreground. */
export function useKeyRepeat() {
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  function stop() {
    clearInterval(timer.current);
    timer.current = undefined;
  }

  function start(send: () => void) {
    stop();
    send();
    timer.current = setInterval(send, REPEAT_INTERVAL);
  }

  useEffect(() => {
    const end = () => {
      clearInterval(timer.current);
      timer.current = undefined;
    };
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") end();
    });
    return () => {
      appState.remove();
      end();
    };
  }, []);

  return { start, stop };
}
