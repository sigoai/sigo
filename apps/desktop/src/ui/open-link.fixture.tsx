import { mount, View } from "nsh";

import { Button, openLink, ToastViewport } from "./index.ts";

const LINKS = [
  ["page", "https://sigo.sh/computers/one"],
  ["local-page", "http://127.0.0.1:8787/computers/one"],
  ["settings", "x-apple.systempreferences:com.apple.Notifications-Settings.extension"],
  ["not-granted", "mailto:someone@sigo.sh"],
] as const;

mount(() => (
  <View class="flex-1 bg-surface-ground">
    {LINKS.map(([id, url]) => (
      <Button label={id} testID={id} onPress={() => void openLink(url)} />
    ))}
    <ToastViewport />
  </View>
));
