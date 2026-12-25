import ExpoModulesCore
import UIKit

/// Hardware keyboard Up/Down for the terminal message box history (SIGO-716). The view wraps the composer, so it
/// sits in the focused text view's responder chain; while `enabled` (empty box, or a recalled send left unchanged)
/// its key commands take priority over the text view's own caret movement.
///
/// It also keeps the punctuation of the message box literal: iOS turns smart quotes and dashes on together with
/// autocorrection, React Native has no switch for them alone, and `--flag` or `"path"` must reach the terminal as typed.
public final class HistoryKeysModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SigoHistoryKeys")
    View(HistoryKeysView.self) {
      Events("onHistoryKey")
      Prop("enabled") { (view: HistoryKeysView, enabled: Bool) in
        view.enabled = enabled
      }
    }
  }
}

final class HistoryKeysView: ExpoView {
  var enabled = false
  let onHistoryKey = EventDispatcher()

  private lazy var historyCommands: [UIKeyCommand] = [
    command(UIKeyCommand.inputUpArrow, #selector(recallPrevious)),
    command(UIKeyCommand.inputDownArrow, #selector(recallNext)),
  ]

  override var keyCommands: [UIKeyCommand]? {
    let inherited = super.keyCommands ?? []
    return enabled ? inherited + historyCommands : inherited
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    keepPunctuationLiteral(in: self)
  }

  private func keepPunctuationLiteral(in view: UIView) {
    if let text = view as? UITextView {
      if text.smartQuotesType != .no { text.smartQuotesType = .no }
      if text.smartDashesType != .no { text.smartDashesType = .no }
      return
    }
    for subview in view.subviews { keepPunctuationLiteral(in: subview) }
  }

  private func command(_ input: String, _ action: Selector) -> UIKeyCommand {
    let command = UIKeyCommand(input: input, modifierFlags: [], action: action)
    command.wantsPriorityOverSystemBehavior = true
    return command
  }

  @objc private func recallPrevious() {
    if enabled { onHistoryKey(["direction": "previous"]) }
  }

  @objc private func recallNext() {
    if enabled { onHistoryKey(["direction": "next"]) }
  }
}
