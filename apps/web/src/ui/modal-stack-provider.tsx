import { createContext, use, useState, type ReactNode } from "react";

import { createModalStackStore, type ModalStackStore } from "./modal-stack-store.ts";

const ModalStackContext = createContext<ModalStackStore | undefined>(undefined);

export function ModalStackProvider({
  children,
  store,
}: {
  children: ReactNode;
  store?: ModalStackStore;
}) {
  const [owned] = useState(() => store ?? createModalStackStore());
  return <ModalStackContext value={store ?? owned}>{children}</ModalStackContext>;
}

/** Standalone dialog trees own their stack. Nested dialogs reuse the closest owner. */
export function DialogStackBoundary({ children }: { children: ReactNode }) {
  return use(ModalStackContext) ? children : <ModalStackProvider>{children}</ModalStackProvider>;
}

export function useModalStackStore(): ModalStackStore {
  const store = use(ModalStackContext);
  if (!store) throw new Error("Dialog content requires a Dialog root.");
  return store;
}
