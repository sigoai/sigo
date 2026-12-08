/** Deterministic layout entity IDs derived from a client-generated intent UUID. */
export function layoutIds(intent: { id: string }): {
  spaceId: string;
  tabId: string;
  paneId: string;
  groupId: string;
} {
  const suffix = intent.id.replaceAll("-", "");
  return {
    spaceId: `sp${suffix}`,
    tabId: `tb${suffix}`,
    paneId: `p${suffix}`,
    groupId: `g${suffix}`,
  };
}
