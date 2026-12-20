import { SettingsGroup, SettingsSection } from "../../ui/index.ts";
import { LocalCoreRow } from "../desktop/desktop-core.tsx";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useLocalCore } from "../environment/use-local-environment.ts";
import {
  DesktopComputerStatus,
  RemoveSigoRow,
  useSigoRemovable,
} from "./desktop-computer-status.tsx";
import { DesktopUpdatesSection } from "./desktop-updates.tsx";

// "General" settings page (DeskSettingsGeneral, decisions 0143 and 0158): This computer first, with Start at login inside
// it on Desktop, then Updates, then Advanced (Local core, Remove Sigo). The local browser has no Host, so it shows only
// This computer and Local core.

export function DesktopGeneral() {
  const desktop = useDesktopBridge();
  const core = useLocalCore().data;
  const removable = useSigoRemovable();
  return (
    <>
      <DesktopComputerStatus />
      {desktop?.updates && <DesktopUpdatesSection />}
      {(core || removable) && (
        <SettingsSection title="Advanced">
          <SettingsGroup>
            <LocalCoreRow />
            <RemoveSigoRow />
          </SettingsGroup>
        </SettingsSection>
      )}
    </>
  );
}
