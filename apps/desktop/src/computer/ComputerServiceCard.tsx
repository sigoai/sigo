import { type Accessor, Text, View } from "nsh";
import {
  type ComputerSnapshot,
  type DegradedModuleSnapshot,
  type UpdaterSnapshot,
} from "sigo-native";

import { SettingsButton, SettingsNotice, SettingsRow, SettingsSwitch } from "../ui/index.ts";
import { describeReach, describeService, LOGIN_ITEM_NOTES } from "./computer-format.ts";
import { createServiceActions } from "./service-actions.ts";

export interface ComputerServiceCardProps {
  readonly snapshot: Accessor<ComputerSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
}

/** This computer (`DeskComputerService.dc.html`): two switches, and what needs you first. */
export function ComputerServiceCard(props: ComputerServiceCardProps) {
  const actions = createServiceActions(props.snapshot, props.updaterSnapshot);
  const problem = () => {
    const found = describeService(props.snapshot().service, props.updaterSnapshot?.());
    return found?.note ? found : undefined;
  };
  const reach = () => describeReach(props.snapshot().service);
  const loginNote = () => LOGIN_ITEM_NOTES[props.snapshot().loginItemIssue];

  return (
    <View testID="desktop-computer-service" class="flex-col gap-[22px]">
      {() => {
        const found = problem();
        const { action, details } = found ?? {};
        return found ? (
          <SettingsNotice
            testID="desktop-computer-problem"
            title={found.title}
            description={found.note}
          >
            {details ? (
              <SettingsButton
                inset
                label="Copy details"
                onPress={() => void actions.copy(details)}
              />
            ) : null}
            {action ? (
              <SettingsButton
                testID="desktop-computer-service-action"
                variant="primary"
                label={found.actionLabel ?? "Try again"}
                disabled={actions.busy()}
                onPress={() => void actions.run(action)}
              />
            ) : null}
          </SettingsNotice>
        ) : null;
      }}
      {() =>
        props.snapshot().degradedModules.length > 0 ? (
          <DegradedModules
            modules={props.snapshot().degradedModules}
            onCopy={(command) => void actions.copy(command)}
          />
        ) : null
      }
      <View class="flex-col">
        <SettingsRow title="Available to your other devices" description={reach().note}>
          <SettingsSwitch
            testID="desktop-computer-reach"
            checked={reach().on}
            disabled={actions.busy()}
            accessibilityLabel="Available to your other devices"
            onChange={(on) => void actions.run(on ? "turnOn" : "turnOff")}
          />
        </SettingsRow>
        <SettingsRow
          title="Start at login"
          description={loginNote()}
          descriptionTestID="desktop-login-item-note"
        >
          {() =>
            loginNote() ? (
              <SettingsButton
                testID="desktop-login-item-settings"
                variant="fix"
                label="Open Login Items"
                onPress={() => void actions.run("openLoginItems")}
              />
            ) : null
          }
          <SettingsSwitch
            testID="desk-settings-general-login-switch"
            checked={props.snapshot().openAtLogin}
            accessibilityLabel="Start at login"
            onChange={(enabled) => void actions.setOpenAtLogin(enabled)}
          />
        </SettingsRow>
        {() =>
          actions.error() ? (
            <Text
              testID="desktop-computer-error"
              role="alert"
              class="text-(--text-label) text-danger"
            >
              {actions.error()}
            </Text>
          ) : null
        }
      </View>
    </View>
  );
}

const MODULE_NAMES: Readonly<Record<string, string>> = {
  bots: "Bots",
  connectors: "Connected service",
};

const COUNTS = ["No", "One", "Two", "Three", "Four", "Five"] as const;

/** The same message, code and next step as `sigo doctor`. A command can be copied. */
function DegradedModules(props: {
  readonly modules: readonly DegradedModuleSnapshot[];
  readonly onCopy: (command: string) => void;
}) {
  const count = props.modules.length;
  return (
    <View
      testID="desktop-computer-degraded"
      role="status"
      class="-mx-3.5 flex-col px-3.5 py-3 rounded-(--radius-card) corner-squircle bg-fill-faint"
    >
      <Text class="text-(--text-body) text-fg">
        {`${COUNTS[count] ?? count} ${count === 1 ? "thing needs" : "things need"} attention. The rest keeps working`}
      </Text>
      <View class="flex-col">
        {props.modules.map((module) => {
          const command = module.recoveryAction.startsWith("sigo ") ? module.recoveryAction : "";
          return (
            <SettingsRow
              title={MODULE_NAMES[module.module] ?? module.module}
              description={command ? module.message : `${module.message}. ${module.recoveryAction}`}
              detail={
                <Text class="font-mono text-(--text-label) text-fg-subtle">{module.code}</Text>
              }
            >
              {command ? (
                <SettingsButton
                  inset
                  label={`Copy ${command}`}
                  onPress={() => props.onCopy(command)}
                />
              ) : null}
            </SettingsRow>
          );
        })}
      </View>
    </View>
  );
}
