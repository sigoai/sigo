#if canImport(UIKit)
    import GhosttyKit
    import UIKit

    @MainActor
    extension UITerminalView {
        /// Nil when the program runs on this device: its echo needs no prediction.
        var preedit: TerminalPreedit? {
            configuration.inMemorySession?.preedit
        }

        func showMarkedText(_ text: String) {
            if let preedit {
                preedit.setMarkedText(text)
            } else {
                surface?.preedit(text)
            }
        }

        /// Sends text as typed and draws it at once when the program is slow to echo it.
        func sendTypedText(_ text: String) {
            switch text {
            case "\n", "\r":
                showMarkedText("")
                sendSyntheticKey(usage: UInt16(UIKeyboardHIDUsage.keyboardReturnOrEnter.rawValue))
                return
            case "\t":
                showMarkedText("")
                sendSyntheticKey(usage: UInt16(UIKeyboardHIDUsage.keyboardTab.rawValue))
                return
            default:
                break
            }
            if let preedit {
                if preedit.typed(text) {
                    performBindingAction("scroll_to_bottom")
                    return
                }
            } else {
                surface?.preedit("")
            }
            // Lines arrive together only when they are not typed, such as from a text replacement.
            if text.contains(where: \.isNewline) {
                surface?.sendText(text)
            } else {
                surface?.sendTypedText(text)
            }
        }

        /// Returns whether the key waits on this device and must not be sent.
        func predictHardwareKey(_ key: UIKey) -> Bool {
            guard let preedit, !inputHandler.hasMarkedText else { return false }
            // A modifier on its own types nothing.
            if (UIKeyboardHIDUsage.keyboardLeftControl.rawValue ... UIKeyboardHIDUsage.keyboardRightGUI.rawValue)
                .contains(key.keyCode.rawValue)
            { return false }
            let plain = key.modifierFlags.intersection([.alternate, .control, .command]).isEmpty
            if plain, key.keyCode == .keyboardDeleteOrBackspace {
                return preedit.deletedBackward()
            } else if plain, let text = TerminalInputText.filteredFunctionKeyText(key.characters), !text.isEmpty {
                return preedit.typed(text)
            } else {
                preedit.otherKey(enter: plain && (key.keyCode == .keyboardReturnOrEnter || key.keyCode == .keypadEnter))
                return false
            }
        }
    }
#endif
