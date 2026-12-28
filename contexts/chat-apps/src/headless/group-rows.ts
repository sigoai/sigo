import type { AllowedGroup } from "../contract.ts";

export type GroupRow = AllowedGroup & { label: string };

export function groupRows(groups: AllowedGroup[]): GroupRow[] {
  return groups.map((group) => {
    const peers = groups.filter((other) => other.id !== group.id && other.name === group.name);
    if (!peers.length) return { ...group, label: group.name };
    let length = 8;
    while (
      length < group.id.length &&
      peers.some((other) => other.id.endsWith(group.id.slice(-length)))
    ) {
      length++;
    }
    return { ...group, label: `${group.name} (${group.id.slice(-length)})` };
  });
}
