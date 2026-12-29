import { useEffect, useState } from "react";

import type { ChatAccount } from "../contract.ts";

const SLOW_MS = 30_000;

/** Accounts that have been connecting for so long that the connection may be at fault. */
export function useSlow(accounts: readonly ChatAccount[]): readonly string[] {
  const connecting = accounts
    .filter((account) => account.status === "connecting")
    .map((account) => account.id);
  const key = connecting.join(" ");
  const [slow, setSlow] = useState<readonly string[]>([]);
  useEffect(() => {
    const ids = key ? key.split(" ") : [];
    const timer = setTimeout(() => setSlow(ids), ids.length > 0 ? SLOW_MS : 0);
    return () => clearTimeout(timer);
  }, [key]);
  return slow.filter((id) => connecting.includes(id));
}
