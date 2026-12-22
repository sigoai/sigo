import { signal, Storage } from "nsh";
import { z } from "zod";

const STORAGE_KEY = "sigo.notifications";

const settingsSchema = z.object({
  needsYou: z.boolean().default(true),
  done: z.boolean().default(true),
});

/** What Sigo may interrupt this computer's user for (Decision 0167). */
export type NotificationSettings = z.infer<typeof settingsSchema>;

const kept = signal<NotificationSettings>(settingsSchema.parse({}));

void Storage.getItem(STORAGE_KEY)
  .then((raw) => {
    if (raw) kept.set(settingsSchema.parse(JSON.parse(raw)));
  })
  .catch(() => {
    // Defaults apply when nothing readable is stored.
  });

export function notificationSettings(): NotificationSettings {
  return kept();
}

export function setNotificationSettings(change: Partial<NotificationSettings>): void {
  const next = { ...kept(), ...change };
  kept.set(next);
  void Storage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {
    // This run still follows the choice.
  });
}
