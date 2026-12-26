import { computed, effect, type JSX, keymap, Text, View } from "nsh";

import { CapsuleButton, IconButton } from "./Button.tsx";

export interface DialogAction {
  readonly label: string;
  readonly disabled?: boolean;
  readonly testID?: string;
  readonly onPress: () => void;
}

export interface DialogMainAction extends DialogAction {
  readonly tone?: "danger" | "filled";
  /** Says what it does while it works, such as `Creating…`. The button keeps its size. */
  readonly busy?: string | undefined;
  /** A required field is empty. */
  readonly waiting?: boolean;
}

export interface DialogBodyProps {
  /** A verb and its object for a question, a name for a form. */
  readonly title: string;
  readonly titleTestID?: string;
  readonly description?: string | undefined;
  /** What went wrong when it belongs to no field. */
  readonly problem?: string | undefined;
  readonly problemTestID?: string;
  /** Only in a dialog that shows something and asks nothing. It never has `Cancel` as well. */
  readonly close?: Omit<DialogAction, "label" | "disabled">;
  readonly cancel?: Partial<DialogAction> & Pick<DialogAction, "onPress">;
  /** A second answer, as quiet as `Cancel`. */
  readonly other?: DialogAction;
  readonly action?: DialogMainAction | undefined;
  /** At the left of the buttons, such as a checkbox. */
  readonly aside?: JSX.Element;
  /** False while the dialog is closed but still mounted, so its key does nothing. */
  readonly open?: boolean;
  /** Under the sentence, for what comes and goes. Each part brings its own space above. */
  readonly details?: () => JSX.Element;
  readonly children?: JSX.Element;
}

/**
 * Inside of a `Dialog`: the title, one sentence, the fields, then the buttons at the bottom right
 * (rules D2 to D4 and D8). `⌘⏎` presses the filled one.
 */
export function DialogBody(props: DialogBodyProps) {
  const press = () => {
    const { action } = props;
    if (action && !action.disabled && !action.waiting && !action.busy) action.onPress();
  };
  // The action changes while it works; its button must not be built again for that.
  const asks = computed(() => props.action !== undefined);
  effect(() => {
    if (props.open === false || !asks()) return;
    return keymap.bind("mod+enter", press, { when: "always", repeat: false, overFocused: true });
  });

  return (
    <View class="flex-col">
      <Text
        role="header"
        class={`text-[17px] leading-[24px] font-semibold text-fg select-none ${props.close ? "pr-9" : ""}`}
        {...(props.titleTestID !== undefined && { testID: props.titleTestID })}
      >
        {props.title}
      </Text>
      {() =>
        props.description ? (
          <Text class="mt-1 text-(--text-body) leading-[20px] text-fg-muted">
            {props.description}
          </Text>
        ) : null
      }
      {() => props.details?.()}
      {props.children ? <View class="mt-5 flex-col gap-4">{props.children}</View> : null}
      {() =>
        props.problem ? (
          <Text
            role="alert"
            class="mt-4 text-(--text-label) leading-[16px] text-danger"
            {...(props.problemTestID !== undefined && { testID: props.problemTestID })}
          >
            {props.problem}
          </Text>
        ) : null
      }
      {props.close ? null : (
        <View class="relative mt-6 flex-row items-center justify-end gap-2">
          {props.cancel ? (
            <CapsuleButton
              size="lg"
              tone="quiet"
              label={props.cancel.label ?? "Cancel"}
              disabled={props.cancel.disabled ?? false}
              {...(props.cancel.testID !== undefined && { testID: props.cancel.testID })}
              onPress={props.cancel.onPress}
            />
          ) : null}
          {props.other ? (
            <CapsuleButton
              size="lg"
              tone="quiet"
              label={props.other.label}
              disabled={props.other.disabled ?? false}
              {...(props.other.testID !== undefined && { testID: props.other.testID })}
              onPress={props.other.onPress}
            />
          ) : null}
          {() =>
            asks() ? (
              <CapsuleButton
                size="lg"
                tone={props.action?.waiting ? "waiting" : (props.action?.tone ?? "primary")}
                label={props.action?.label ?? ""}
                keys="⌘⏎"
                busy={props.action?.busy}
                disabled={Boolean(props.action?.disabled || props.action?.waiting)}
                testID={props.action?.testID ?? "dialog-action"}
                onPress={press}
              />
            ) : null
          }
          {/* Last, because the keyboard starts at the first control: `Cancel`, not a checkbox. */}
          {props.aside ? (
            <View class="absolute left-0 inset-y-0 justify-center">{props.aside}</View>
          ) : null}
        </View>
      )}
      {props.close ? (
        <IconButton
          icon="x"
          iconSize="sm"
          tone="subtle"
          class="absolute -top-1 -right-1 rounded-(--radius-capsule)"
          accessibilityLabel="Close"
          {...(props.close.testID !== undefined && { testID: props.close.testID })}
          onPress={props.close.onPress}
        />
      ) : null}
    </View>
  );
}
