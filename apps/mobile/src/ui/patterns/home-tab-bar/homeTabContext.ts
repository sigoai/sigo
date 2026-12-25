import { createContext, use, type ReactNode } from "react";

import type { TabBarProps } from "./tabBarProps.ts";

export type HomeTabKey = "inbox" | "bots" | "computers";

export interface HomeTabBarProps extends TabBarProps<HomeTabKey> {
  readonly inbox: ReactNode;
  readonly bots: ReactNode;
  readonly computers: ReactNode;
  readonly hidden?: boolean;
}

export const HomeTabContext = createContext<HomeTabBarProps | undefined>(undefined);

export function useHomeTabContext(): HomeTabBarProps {
  const context = use(HomeTabContext);
  if (!context) throw new Error("Home routes must be rendered inside HomeTabBar");
  return context;
}

export const HomeTabBottomInsetContext = createContext(0);

/** Native tab safe area already accounts for tab bar height; regular pages and the iPad sidebar default to no extra inset. */
export function useHomeTabBottomInset(): number {
  return use(HomeTabBottomInsetContext);
}
