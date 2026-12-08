import { requireOptionalNativeModule, type EventSubscription } from "expo";

// Native module for lock-screen Live Activities (iOS only). Return values are external inputs at the native boundary and validated by src/live-activity.ts.

interface LiveActivityEvents {
  onPushToStartToken(event: { token: string }): void;
  onActivityToken(event: { token: string; id: string }): void;
  onActivityEnded(event: { id: string }): void;
}

interface LiveActivityModule {
  /** True on iOS 17.2+ when the user has not disabled Live Activities in Settings. */
  isSupported(): boolean;
  /** Signing aps-environment for this build: "sandbox" or "production". */
  apnsEnvironment(): string;
  /** Writes the 32-byte base64 display key to the App Group file so the Widget Extension can decrypt the top request. */
  writeDisplayKey(installation: string, key: string): Promise<void>;
  /** Current push-to-start token (hex), or null if not yet available. */
  pushToStartToken(): string | null;
  /** Starts observing tokens and Live Activity lifecycle events (cannot be named startObserving: reserved by Expo events). */
  observeTokens(): void;
  /** Immediately ends all Sigo Live Activities on this device (called on foreground when ended on gateway or count reaches 0). */
  endActivities(): Promise<void>;
  addListener<E extends keyof LiveActivityEvents>(
    event: E,
    listener: LiveActivityEvents[E],
  ): EventSubscription;
}

/** Null on Android and older builds that do not include this module. */
export const LiveActivityNative: LiveActivityModule | null =
  requireOptionalNativeModule<LiveActivityModule>("SigoLiveActivity");
