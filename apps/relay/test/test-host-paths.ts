/** Request names that the JSON test Host in `test-host-responder.ts` answers. */
export const TEST_HOST_PATHS = {
  grant: "/test/grant",
  ticket: "/test/ticket",
  approval: "/test/approval",
  devices: "/test/devices",
} as const;
