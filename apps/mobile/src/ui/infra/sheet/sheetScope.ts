// Current feature-owned sheet scope: provided by `<Sheet>` to its body for host detection and wiring --
// `SheetHeader` publishes the top bar to the native header slot and its close button cancels this sheet,
// `SheetScrollView` / `SheetFlashList` claim themselves as the native sheet's scrollable, and child `<Sheet>` instances stack on top.
// Leaf module (depends only on react) so native libraries are not pulled into every component.
import { createContext, useContext, type ReactNode } from "react";

/** Scroll container instance that the native sheet can adopt (ScrollView / FlatList ref). */
export type SheetScrollable = object;

export interface SheetScope {
  readonly id: string;
  readonly cancel: () => void;
  /** Claim a scroll container as the native sheet's scrollable; returns a release callback. Stable reference. */
  readonly claimScrollable: (scrollable: SheetScrollable) => () => void;
  /** Render a top bar into the native header slot; returns a release callback. Stable reference. */
  readonly publishHeader: (header: ReactNode) => () => void;
}

export const SheetScopeContext = createContext<SheetScope | null>(null);

/** Current feature-owned sheet scope; `null` when outside any sheet. */
export function useSheetScope(): SheetScope | null {
  return useContext(SheetScopeContext);
}

/**
 * Scrollable claim registry for a sheet: native recognizes only one scrollable at a time;
 * the latest claimant takes effect, and releasing falls back to the previous active one.
 */
export class SheetScrollableClaims {
  private readonly claims: SheetScrollable[] = [];
  private readonly listeners = new Set<() => void>();
  private ref: { readonly current: SheetScrollable | null } = { current: null };

  readonly claim = (scrollable: SheetScrollable): (() => void) => {
    this.claims.push(scrollable);
    this.sync();
    return () => {
      const index = this.claims.lastIndexOf(scrollable);
      if (index >= 0) this.claims.splice(index, 1);
      this.sync();
    };
  };

  readonly getRef = (): { readonly current: SheetScrollable | null } => this.ref;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private sync(): void {
    const top = this.claims.at(-1) ?? null;
    if (this.ref.current === top) return;
    this.ref = { current: top };
    this.listeners.forEach((listener) => listener());
  }
}

/** Header slot for a sheet: `SheetHeader` in the body publishes to it and `<Sheet>` renders into the native header slot. */
export class SheetHeaderSlot {
  private header: ReactNode = null;
  private owner: object | null = null;
  private readonly listeners = new Set<() => void>();

  readonly publish = (header: ReactNode): (() => void) => {
    const owner = {};
    this.owner = owner;
    this.set(header);
    return () => {
      if (this.owner !== owner) return;
      this.owner = null;
      this.set(null);
    };
  };

  readonly get = (): ReactNode => this.header;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(header: ReactNode): void {
    this.header = header;
    this.listeners.forEach((listener) => listener());
  }
}
