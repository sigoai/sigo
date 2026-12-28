// What the pages of Chat apps share: the field for a credential, and the ways out to the clipboard and the browser.
import { CHAT_APP_GLYPHS, type AccountBlock } from "@sigo/chat-apps/headless";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert, Pressable, Text, TextInput, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button } from "../ui/index.ts";

export const HINT = "text-body text-fg-muted";

export function AppMark({ app }: { readonly app: AccountBlock["app"] }) {
  const colors = useThemeColors();
  const glyph = CHAT_APP_GLYPHS[app];
  return (
    <Svg width={24} height={24} viewBox={glyph.viewBox}>
      {glyph.paths.map((path) => (
        <Path key={path} fillRule="evenodd" d={path} fill={colors.fg} />
      ))}
    </Svg>
  );
}

export function Failure({ children }: { readonly children: string }) {
  return (
    <Text
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className="mt-1.5 text-body text-danger"
    >
      {children}
    </Text>
  );
}

/** Puts the text on the clipboard. If that fails, `instead` says how to go on without it. */
export async function copyText(text: string, what: string, instead: string): Promise<boolean> {
  try {
    if (await Clipboard.setStringAsync(text)) return true;
  } catch {
    // The same as a clipboard that did not take the text.
  }
  Alert.alert(`Could not copy ${what}`, instead);
  return false;
}

export function TextLink({
  label,
  accessibilityLabel,
  url,
}: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly url: string;
}) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={() => void openLink(url)}
      className="min-h-[44px] justify-center self-start active:opacity-70"
    >
      <Text className="text-title font-medium text-fg underline">{label}</Text>
    </Pressable>
  );
}

/** A value from another app. The system must not offer to keep it, so autofill is off. */
export function CredentialField({
  label,
  placeholder,
  value,
  onEdit,
  secret,
  disabled,
  testID,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onEdit: (value: string) => void;
  readonly secret: boolean;
  readonly disabled: boolean;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const [focused, setFocused] = useState(false);
  async function paste() {
    try {
      const text = await Clipboard.getStringAsync();
      if (text.trim()) onEdit(text.trim());
      else Alert.alert("Nothing to paste", `Copy the ${label} first.`);
    } catch {
      Alert.alert("Could not read the clipboard", "Paste into the field instead.");
    }
  }
  return (
    <View>
      <Text className="text-body font-medium text-fg-muted">{label}</Text>
      <View
        className={`mt-1.5 min-h-[56px] flex-row items-center gap-2 rounded-[16px] border bg-fill-faint pl-3 pr-3.5 ${focused ? "border-line-focus" : "border-line-well"}`}
      >
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          placeholder={placeholder}
          placeholderTextColor={colors.fgMuted}
          secureTextEntry={secret}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          // Next to a masked field iOS offers Passwords, unless both have a type that is not a sign-in.
          textContentType="oneTimeCode"
          editable={!disabled}
          value={value}
          onChangeText={onEdit}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className="min-w-0 flex-1 py-3 text-title text-fg"
        />
        <Button
          variant="ghost"
          testID={`${testID}-paste`}
          accessibilityLabel={`Paste ${label}`}
          disabled={disabled}
          onPress={() => void paste()}
        >
          Paste
        </Button>
      </View>
    </View>
  );
}
