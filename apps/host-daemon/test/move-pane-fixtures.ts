import { layoutIds, type LayoutNode } from "@sigo/layout/contract";

export const block = (
  id: string,
  terminal: string,
  extra?: Partial<LayoutNode> & Record<string, unknown>,
): LayoutNode => ({
  id,
  type: "block",
  content: { terminal },
  ...extra,
});

export const CREATION_ID: string = "11111111-1111-4111-8111-111111111111";
export const EXPECTED_GROUP_ID: string = layoutIds({ id: CREATION_ID }).groupId;
