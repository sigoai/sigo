import { Alert, Linking } from "react-native";

/** Open a web or mail address in the system. A link nothing can open says so instead of looking dead. */
export async function openLink(url: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert("Could not open the link", url);
  }
}
