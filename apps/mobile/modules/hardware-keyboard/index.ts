import { requireOptionalNativeModule } from "expo";

// Hardware keyboard connection signal (SIGO-719): iOS `GCKeyboard`, Android `Configuration.keyboard`. Event
// payloads are external input and are validated by src/hardware-keyboard.ts. Null where the module is not built
// (web, tests, an app binary that predates it).

export interface HardwareKeyboardModule {
  /** Whether a hardware keyboard is attached right now. */
  isConnected(): boolean;
  /**
   * `onChange` fires with `{ connected: boolean }` when a keyboard attaches or detaches; `onDigit` with
   * `{ digit: 1..9 }` when one of its number keys goes down (iOS).
   */
  addListener(name: "onChange" | "onDigit", listener: (event: unknown) => void): { remove(): void };
}

export const HardwareKeyboardNative =
  requireOptionalNativeModule<HardwareKeyboardModule>("SigoHardwareKeyboard");
