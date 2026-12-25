// What the navigation opens from the Spaces page.

export interface OpenedSpaceTarget {
  readonly environmentId: string;
  readonly computerName: string;
  readonly coreId: string;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly branch?: string | undefined;
}

/** What no Space of a computer shows; it has a page like a Space (decision 0202). */
export interface OpenedOutsideTarget {
  readonly environmentId: string;
  readonly computerName: string;
  readonly outside: true;
}

export type SpacePageTarget = OpenedSpaceTarget | OpenedOutsideTarget;

export function isOutsideTarget(target: SpacePageTarget): target is OpenedOutsideTarget {
  return "outside" in target;
}

export const OUTSIDE_NAME = "Not in a Space";
