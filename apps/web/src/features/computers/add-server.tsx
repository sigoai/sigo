import { normalizeUserCode } from "@sigo/accounts/contract";
import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import { useMutation } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useId, useRef, useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
} from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { isComposingKey, usesAppleKeyboard } from "../../ui/lib/editor-keyboard.ts";
import { decideDevice, readDeviceReview } from "../account/account-api.ts";

const COMMAND = "sigo computer link --device-code";

function AddServerDialog({ service, close }: { service: URL; close: () => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [copied, setCopied] = useState(false);
  const code = normalizeUserCode(value);
  // Reading the code claims it for the account. Do it only on an explicit submission.
  const refresh = useRefreshAccountEnvironments(service.origin);
  const link = useMutation({
    retry: false,
    mutationFn: async (code: string) => {
      if ((await readDeviceReview(service, code))?.status !== "pending") {
        setInvalid(true);
        return;
      }
      await decideDevice(service, code, "approve");
      close();
      await refresh();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !link.isPending && close()}>
      <DialogContent
        showCloseButton={false}
        className="gap-5 bg-surface-popover p-6 text-body sm:max-w-100"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
      >
        <DialogTitle className="m-0 leading-6 font-semibold">
          Add a server without a screen
        </DialogTitle>
        <DialogDescription className="-mt-4 text-body">
          Run this on the server, then type the code it shows.
        </DialogDescription>
        <div className="flex h-9 items-center gap-2 rounded-row bg-fill-faint px-3">
          <code className="flex-1 text-label">{COMMAND}</code>
          <Button
            type="button"
            variant="ghost"
            size="small"
            onClick={() =>
              void copyText(COMMAND, "Select and copy the command manually.").then(setCopied)
            }
          >
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <form
          className="mt-0 flex flex-col gap-1.5"
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || isComposingKey(event))
              return;
            event.preventDefault();
            if (!event.repeat && value.trim() && !link.isPending)
              event.currentTarget.requestSubmit();
          }}
          onSubmit={(event) => {
            event.preventDefault();
            if (!code) {
              setInvalid(true);
              return;
            }
            link.mutate(code);
          }}
        >
          <Label htmlFor={id} className="leading-4">
            Code
          </Label>
          <Input
            ref={input}
            id={id}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="h-9 rounded-row bg-fill-faint px-3 font-mono focus-within:ring-2 focus-within:ring-line-focus focus-within:ring-inset"
            aria-invalid={invalid}
            disabled={link.isPending}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setInvalid(false);
              link.reset();
            }}
          />
          {invalid && (
            <p role="alert" className="m-0 text-label text-danger">
              No server shows this code. Check it, or run the command again.
            </p>
          )}
          {link.isError && (
            <p role="alert" className="m-0 text-label text-danger">
              Couldn't add the server. Check your connection and try again.
            </p>
          )}
          <DialogFooter className="mt-4.5 [&>button]:h-8 [&>button]:flex-none [&>button]:text-body">
            <Button type="button" variant="ghost" onClick={close} disabled={link.isPending}>
              Cancel
            </Button>
            <Button
              type="submit"
              aria-keyshortcuts={usesAppleKeyboard ? "Meta+Enter" : "Control+Enter"}
              variant="primary"
              className="disabled:bg-fill-regular disabled:text-fg-disabled disabled:opacity-100"
              loading={link.isPending}
              disabled={!value.trim()}
            >
              Add server
              <span aria-hidden="true" className="text-label font-normal opacity-60">
                {usesAppleKeyboard ? "\u2318\u23ce" : "Ctrl\u23ce"}
              </span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DevicesMenu({ service }: { service: URL }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="small" iconOnly aria-label="More">
            <Ellipsis aria-hidden="true" className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setAdding(true)}>
            Server without a screen…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {adding && <AddServerDialog service={service} close={() => setAdding(false)} />}
    </>
  );
}
