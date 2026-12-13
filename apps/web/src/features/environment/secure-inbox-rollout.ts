// The trusted-device Inbox integration stays opt-in until the coordinated client cutover (SIGO-759).
export const secureInboxEnabled = import.meta.env.VITE_SIGO_SECURE_INBOX === "1";
