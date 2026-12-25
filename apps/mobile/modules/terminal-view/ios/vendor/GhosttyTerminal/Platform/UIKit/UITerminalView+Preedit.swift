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
                preedit.typed(text)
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

        func predictHardwareKey(_ key: UIKey) {
            guard let preedit, !inputHandler.hasMarkedText else { return }
            // A modifier on its own types nothing.
            if (UIKeyboardHIDUsage.keyboardLeftControl.rawValue ... UIKeyboardHIDUsage.keyboardRightGUI.rawValue)
                .contains(key.keyCode.rawValue)
            { return }
            let plain = key.modifierFlags.intersection([.alternate, .control, .command]).isEmpty
            if plain, key.keyCode == .keyboardDeleteOrBackspace {
                preedit.deletedBackward()
            } else if plain, let text = TerminalInputText.filteredFunctionKeyText(key.characters), !text.isEmpty {
                preedit.typed(text)
            } else {
                preedit.otherKey()
            }
        }
    }
#endif
