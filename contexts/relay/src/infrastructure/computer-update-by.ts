import { z } from "zod";

const updateBySchema = z.object({ SIGO_COMPUTER_UPDATE_BY: z.iso.date() });

/**
 * The day (`2027-01-24`) by which computers without an origin must run a newer Sigo (ADR-0100, Migration). Clients show
 * it in Settings > Devices. Unset, or not a date, means that there is no day yet.
 */
export function readComputerUpdateBy(env: unknown): string | undefined {
  const parsed = updateBySchema.safeParse(env);
  return parsed.success ? parsed.data.SIGO_COMPUTER_UPDATE_BY : undefined;
}
