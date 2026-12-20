import { toast } from "../sonner.tsx";

/** Writes `value` to the browser clipboard; on failure toasts `failure` and resolves `false`. */
export async function copyText(value: string, failure: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    // The clipboard refused (no permission, insecure context): report it instead of claiming the copy.
    toast.error(failure);
    return false;
  }
}
