const PREFIX = "sigo:explainer-availability:v1:";

function servicePrefix(origin: string): string {
  return PREFIX + encodeURIComponent(origin) + ":";
}

export function explainerAvailabilityKey(origin: string, accountId: string): string {
  return servicePrefix(origin) + encodeURIComponent(accountId);
}

export function clearExplainerAvailability(origin: string): void {
  try {
    const prefix = servicePrefix(origin);
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
  } catch {
    // Local availability is optional if the browser does not expose storage.
  }
}
