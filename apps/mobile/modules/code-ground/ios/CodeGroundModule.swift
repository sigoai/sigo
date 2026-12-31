import ExpoModulesCore
import ObjectiveC
import UIKit

/// Rounds the ground behind code in a line of text (IOSChat board). React Native has neither radius nor padding for
/// text inside text, and it makes its layout manager itself, so the drawing method of UIKit is where this can be done.
/// Only a ground behind the code font changes. Android draws it square.
public final class CodeGroundModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SigoCodeGround")

    OnCreate { _ = Self.install }
  }

  private static let install: Void = {
    let original = #selector(NSLayoutManager.fillBackgroundRectArray(_:count:forCharacterRange:color:))
    let rounded = #selector(NSLayoutManager.sigoFillBackgroundRectArray(_:count:forCharacterRange:color:))
    guard let from = class_getInstanceMethod(NSLayoutManager.self, original),
      let to = class_getInstanceMethod(NSLayoutManager.self, rounded)
    else { return }
    method_exchangeImplementations(from, to)
  }()
}

extension NSLayoutManager {
  @objc fileprivate func sigoFillBackgroundRectArray(
    _ rects: UnsafePointer<CGRect>, count: Int, forCharacterRange range: NSRange, color: UIColor
  ) {
    guard let textStorage, range.location < textStorage.length,
      let font = textStorage.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont,
      font.fontName.hasPrefix("JetBrainsMono")
    else {
      // The implementations are exchanged: this is UIKit's own.
      sigoFillBackgroundRectArray(rects, count: count, forCharacterRange: range, color: color)
      return
    }
    color.setFill()
    for rect in UnsafeBufferPointer(start: rects, count: count) {
      UIBezierPath(roundedRect: rect.insetBy(dx: 0, dy: 1.5), cornerRadius: 6).fill()
    }
  }
}
