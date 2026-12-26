import { type Accessor, computed, signal } from "nsh";
import { type SidebarInboxSliceVm, SigoProjection } from "sigo-native";

/** What waits on every computer. `undefined` until it is known, and always without the projection. */
export function watchInbox(
  fixture?: Accessor<SidebarInboxSliceVm | undefined>,
): Accessor<SidebarInboxSliceVm | undefined> {
  if (fixture) return fixture;
  const live = signal<Accessor<SidebarInboxSliceVm> | undefined>(undefined);
  void SigoProjection.sidebarInbox()
    .then((accessor) => live.set(accessor))
    .catch(() => {
      // Without the projection there is nothing to say about any terminal.
    });
  return computed(() => live()?.());
}
