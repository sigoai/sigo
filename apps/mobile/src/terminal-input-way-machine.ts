// Automatic way-of-typing rules for one phone terminal pane (SIGO-719; decisions 0128 section 3, 0129 section 5).
// Two reasons switch to Direct typing on their own: a full-screen program holding the alternate screen, and an
// attached hardware keyboard. Each reason switches back when it ends, unless the user switched by hand while it
// held; the manual choice is what the pane returns to and is remembered until the pane closes. A shell prompt
// never switches on its own.
//
// Screen and keyboard events carry the full current state, not a delta, and a report that repeats the known state
// changes nothing. The emulator reports its own screen after every (re)attach replay, so connecting while a
// program is already open counts as entering it, and reconnecting into the same program keeps an override.

export type TerminalInputWay = "messageBox" | "directTyping";

export type InputWayEvent =
  /** The emulator's screen: `alternate` while a full-screen program (vim, less, htop) holds it. */
  | { type: "screen"; alternate: boolean }
  /** Whether a hardware keyboard is attached to the device. */
  | { type: "hardwareKeyboard"; connected: boolean }
  /** The user switched with the input switch (or an action that implies a way, such as Insert without Enter). */
  | { type: "manual"; way: TerminalInputWay };

/** One reason to type directly: whether it holds, and whether the user switched by hand while it held. */
interface AutomaticReason {
  readonly active: boolean;
  readonly overridden: boolean;
}

export interface InputWayState {
  /** The way of typing the pane shows. */
  readonly way: TerminalInputWay;
  /** The last manual choice; the way the pane returns to once no automatic reason applies. */
  readonly manual: TerminalInputWay | undefined;
  readonly alternateScreen: AutomaticReason;
  readonly hardwareKeyboard: AutomaticReason;
}

const IDLE: AutomaticReason = { active: false, overridden: false };

export const INITIAL_INPUT_WAY_STATE: InputWayState = {
  way: "messageBox",
  manual: undefined,
  alternateScreen: IDLE,
  hardwareKeyboard: IDLE,
};

/** A reason that starts holds without an override; one that ends forgets its override. */
function toggle(reason: AutomaticReason, active: boolean): AutomaticReason {
  return reason.active === active ? reason : { active, overridden: false };
}

/** A manual switch overrides every reason that holds at that moment. */
function override(reason: AutomaticReason): AutomaticReason {
  return reason.active && !reason.overridden ? { active: true, overridden: true } : reason;
}

function wayOf(state: Omit<InputWayState, "way">): TerminalInputWay {
  const automatic = [state.alternateScreen, state.hardwareKeyboard].some(
    (reason) => reason.active && !reason.overridden,
  );
  return automatic ? "directTyping" : (state.manual ?? "messageBox");
}

/** Applies one event; returns `state` itself when nothing changed. */
export function reduceInputWay(state: InputWayState, event: InputWayEvent): InputWayState {
  let next: Omit<InputWayState, "way">;
  switch (event.type) {
    case "screen": {
      const alternateScreen = toggle(state.alternateScreen, event.alternate);
      if (alternateScreen === state.alternateScreen) return state;
      next = { ...state, alternateScreen };
      break;
    }
    case "hardwareKeyboard": {
      const hardwareKeyboard = toggle(state.hardwareKeyboard, event.connected);
      if (hardwareKeyboard === state.hardwareKeyboard) return state;
      next = { ...state, hardwareKeyboard };
      break;
    }
    case "manual": {
      const alternateScreen = override(state.alternateScreen);
      const hardwareKeyboard = override(state.hardwareKeyboard);
      if (
        state.manual === event.way &&
        alternateScreen === state.alternateScreen &&
        hardwareKeyboard === state.hardwareKeyboard
      )
        return state;
      next = { manual: event.way, alternateScreen, hardwareKeyboard };
      break;
    }
  }
  return { ...next, way: wayOf(next) };
}
