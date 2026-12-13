export const exitCodes = {
  success: 0,
  failed: 1,
  usage: 2,
  sign_in_required: 3,
  account_mismatch: 4,
  computer_offline: 5,
  approval_required: 6,
  remote_write_disabled: 7,
  document_conflict: 8,
  wait_timeout: 9,
  cloud_wake_failed: 10,
} as const;
