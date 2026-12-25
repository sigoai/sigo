import Speech
import UIKit

/// The languages the person most likely speaks: the keyboard they type with, then their languages in order.
enum DictationLanguage {
  @MainActor
  static func spoken() -> [String] {
    [UITextInputMode.activeInputModes.first?.primaryLanguage].compactMap { $0 } + Locale.preferredLanguages
  }

  /// The first locale of `supported` that fits a spoken language. The system's own default is nil when the language and
  /// region of the phone have no recognizer together (Chinese in the United States), so script decides before region.
  static func match(_ spoken: [String], in supported: [Locale], where usable: (Locale) -> Bool = { _ in true })
    -> Locale?
  {
    let supported = supported.sorted { $0.identifier < $1.identifier }
    for identifier in spoken {
      let wanted = Locale.Language(identifier: identifier)
      let sameScript = supported.filter {
        $0.language.languageCode == wanted.languageCode && script(of: $0.language) == script(of: wanted)
      }
      // The region that was asked for comes first.
      let candidates = sameScript.filter { $0.region == wanted.region } + sameScript
      if let locale = candidates.first(where: usable) { return locale }
    }
    return nil
  }

  private static func script(of language: Locale.Language) -> Locale.Script? {
    Locale.Language(identifier: language.maximalIdentifier).script
  }
}
