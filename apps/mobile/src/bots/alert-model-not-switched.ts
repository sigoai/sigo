import { Alert } from "react-native";

export function alertModelNotSwitched() {
  Alert.alert("Could not change the model", "Check the connection to this Bot and try again.");
}
