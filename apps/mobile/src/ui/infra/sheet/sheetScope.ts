// Current feature-owned sheet scope: provided by `<Sheet>` to its body for host detection and wiring --
// `SheetHeader` publishes the top bar to the native header slot and its close button cancels this sheet,
// `SheetScrollView` / `SheetFlashList` claim themselves as the native sheet's scrollable, and child `<Sheet>` instances stack on top.
// Leaf module (depends only on react) so native libraries are not pulled into every component.
import { createStore } from "@sigo/state";
import { createContext, useContext, type ReactNode } from "react";

/** Scroll container instance that the native sheet can adopt (ScrollView / FlatList ref). */
export type SheetScrollable = object;

export interface SheetScope {
  readonly id: string;
  readonly cancel: () => void;
  /** What the header leaves free over itself for the grabber; 0 without one. */
  readonly grabberRoom: number;
  /** Opens a sheet of two heights to its full one. */
  readonly expand: () => void;
  /** Claim a scroll container as the native sheet's scrollable; returns a release callback. Stable reference. */
  readonly claimScrollable: (scrollable: SheetScrollable) => () => void;
  /** Render a top bar into the native header slot; returns a release callback. Stable reference. */
  readonly publishHeader: (header: ReactNode) => () => void;
  /** Render content into the keyboard-aware native footer slot. */
  readonly publishFooter: (footer: ReactNode) => () => void;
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
  private readonly claims: { readonly current: SheetScrollable }[] = [];
  readonly store = createStore<{ ref: { readonly current: SheetScrollable | null } }>(() => ({
    ref: { current: null },
  }));

  readonly claim = (scrollable: SheetScrollable): (() => void) => {
    const claim = { current: scrollable };
    this.claims.push(claim);
    this.sync();
    return () => {
      const index = this.claims.indexOf(claim);
      if (index >= 0) this.claims.splice(index, 1);
      this.sync();
    };
  };

  private sync(): void {
    const ref = this.claims.at(-1) ?? this.store.getInitialState().ref;
    if (this.store.getState().ref !== ref) this.store.setState({ ref });
  }
}

/** A body declaration publishes content that the sheet renders in a separate native slot. */
export class SheetContentSlot {
  readonly store = createStore<{ content: ReactNode }>(() => ({ content: null }));
  private owner: object | null = null;

  readonly publish = (content: ReactNode): (() => void) => {
    const owner = {};
    this.owner = owner;
    this.store.setState({ content });
    return () => {
      if (this.owner !== owner) return;
      this.owner = null;
      this.store.setState({ content: null });
    };
  };
}
