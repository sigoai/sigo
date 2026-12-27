import { Text, View, split } from "nsh";

import { Button, Tooltip } from "../ui/index.ts";

const says = (lines: number) => lines.toLocaleString("en-US");

/** Lines added and removed, with one look everywhere (`ChangeCounts.dc.html`, decision 0195). */
export function ChangeCounts(props: {
  readonly added: number;
  readonly removed: number;
  readonly tooltip?: string;
  readonly testID?: string;
}) {
  const [passed] = split(props, ["testID"]);
  return (
    <View
      accessibilityLabel={`${says(props.added)} lines added, ${says(props.removed)} removed`}
      class="shrink-0 flex-row items-center gap-1.5"
      {...passed}
      {...(props.tooltip !== undefined && { tooltip: <Tooltip>{props.tooltip}</Tooltip> })}
    >
      {props.added > 0 ? (
        <Text class="text-(--text-label) text-fg-diff-added tabular-nums select-none">
          {`+${says(props.added)}`}
        </Text>
      ) : null}
      {props.removed > 0 ? (
        <Text class="text-(--text-label) text-fg-diff-removed tabular-nums select-none">
          {`−${says(props.removed)}`}
        </Text>
      ) : null}
    </View>
  );
}

/** What stands in place of the lines of one file. */
export function ChangeNote(props: {
  readonly text: string;
  readonly action?: { readonly testID: string; readonly label: string; readonly run: () => void };
}) {
  return (
    <View class="min-h-[40px] px-5 pb-3 flex-row items-center gap-3">
      <Text class="text-(--text-body-sm) text-fg-muted select-none">{props.text}</Text>
      {props.action ? (
        <Button
          testID={props.action.testID}
          size="sm"
          variant="secondary"
          onPress={props.action.run}
        >
          {props.action.label}
        </Button>
      ) : null}
    </View>
  );
}

/** Everything was committed while the sheet was open. */
export function ChangesClean(props: { readonly folder: string }) {
  return (
    <View
      testID="changes-sheet-clean"
      role="status"
      class="flex-1 items-center justify-center px-6 pb-14"
    >
      <Text class="text-(--text-body) font-semibold text-fg select-none">
        Everything is committed
      </Text>
      <Text class="mt-1 text-(--text-body-sm) text-fg-muted select-none">
        {`What you or an agent changes in ${props.folder || "this folder"} next is shown here.`}
      </Text>
    </View>
  );
}

export function ChangesOffline(props: { readonly offline: boolean }) {
  return (
    <>
      {props.offline ? (
        <View
          testID="changes-sheet-offline"
          role="status"
          class="min-h-[32px] shrink-0 px-5 pb-1 flex-row items-center"
        >
          <Text class="flex-1 text-(--text-body) text-fg-muted truncate select-none">
            This computer is offline. These are the last changes read.
          </Text>
        </View>
      ) : null}
    </>
  );
}
