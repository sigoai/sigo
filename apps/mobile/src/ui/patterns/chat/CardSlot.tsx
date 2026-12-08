// Card slot: the UI knows no domain cards; the shell registers renderers by kind (`terminal/...`, `bot/...`).
// Unregistered kinds render the shell-provided fallback (nothing by default) without guessing the payload.
import { createContext, use, type ReactNode } from "react";

export type ChatCardRenderer = (payload: unknown) => ReactNode;

export interface ChatCardRegistry {
  readonly renderers: Readonly<Record<string, ChatCardRenderer>>;
  /** How to render an unregistered kind (default = render nothing). */
  readonly fallback?: (kind: string) => ReactNode;
}

const CardRegistryContext = createContext<ChatCardRegistry>({ renderers: {} });

export function ChatCardRegistryProvider({
  registry,
  children,
}: {
  readonly registry: ChatCardRegistry;
  readonly children: ReactNode;
}) {
  return <CardRegistryContext value={registry}>{children}</CardRegistryContext>;
}

export function CardSlot({ kind, payload }: { readonly kind: string; readonly payload: unknown }) {
  const registry = use(CardRegistryContext);
  const render = Object.hasOwn(registry.renderers, kind) ? registry.renderers[kind] : undefined;
  if (render !== undefined) return render(payload);
  return registry.fallback?.(kind) ?? null;
}
