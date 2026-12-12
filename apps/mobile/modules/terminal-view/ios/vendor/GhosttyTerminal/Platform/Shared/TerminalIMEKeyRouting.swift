import Foundation

/// Routes hardware keys to UIKit to start or continue composition (SIGO-150).
///
/// Route letters to the active composing IME to start composition, and route all
/// keys during composition to let it select or edit candidates. Control and
/// Command shortcuts and keys in non-composing input modes go to the terminal.
enum TerminalIMEKeyRouting {
    static func shouldDeferToInputMethod(
        language: String?,
        hasMarkedText: Bool,
        characters: String,
        control: Bool,
        command: Bool
    ) -> Bool {
        guard languageUsesComposition(language), !control, !command else { return false }
        if hasMarkedText { return true }
        guard characters.unicodeScalars.count == 1,
              let scalar = characters.unicodeScalars.first
        else { return false }
        return scalar.isASCII && scalar.properties.isAlphabetic
    }

    /// Chinese (including Pinyin, Zhuyin, and Jyutping), Japanese, and Korean IMEs use composition.
    static func languageUsesComposition(_ language: String?) -> Bool {
        guard let language else { return false }
        return ["zh", "yue", "ja", "ko"].contains { language == $0 || language.hasPrefix($0 + "-") }
    }
}
