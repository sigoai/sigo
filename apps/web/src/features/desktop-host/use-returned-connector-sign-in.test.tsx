import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { awaitSignInAnswer } from "../connectors/connector-sign-in.ts";
import { useReturnedConnectorSignIn } from "./use-returned-connector-sign-in.ts";

const state = "random_part-1.c2guc2lnby5kZXNrdG9w";

test("the answer from the system browser goes to the dialog that waits for it, once", () => {
  let deliver: (answer: string) => void = () => undefined;
  renderHook(() =>
    useReturnedConnectorSignIn({
      onConnectorSignInReturned(listener: (answer: string) => void) {
        deliver = listener;
        return () => undefined;
      },
    }),
  );
  const onAnswer = vi.fn();
  awaitSignInAnswer(state, onAnswer);

  deliver("code=stolen&state=somebody-elses-state");
  expect(onAnswer).not.toHaveBeenCalled();

  deliver(`code=c-1&state=${state}`);
  deliver(`code=c-1&state=${state}`);
  expect(onAnswer).toHaveBeenCalledOnce();
  expect(onAnswer).toHaveBeenCalledWith({ state, code: "c-1" });
});
