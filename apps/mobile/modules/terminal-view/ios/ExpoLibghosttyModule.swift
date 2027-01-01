import ExpoModulesCore

public class ExpoLibghosttyModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ExpoLibghostty")

    View(ExpoLibghosttyView.self) {
      Events("onInput", "onHeldInput", "onResize", "onTextSelection", "onTerminalModes", "onContentRows", "onModifiersUsed", "onScrolledUp")

      Prop("readOnly") { (view: ExpoLibghosttyView, value: Bool?) in
        view.readOnly = value ?? false
      }

      AsyncFunction("viewportText") { (view: ExpoLibghosttyView) in
        view.viewportText()
      }.runOnQueue(.main)

      Prop("modifiers") { (view: ExpoLibghosttyView, modifiers: TerminalModifiersRecord?) in
        view.setModifiers(modifiers)
      }

      Prop("scrollsProgram") { (view: ExpoLibghosttyView, value: Bool?) in
        view.scrollsProgram = value ?? false
      }

      Prop("holdsLines") { (view: ExpoLibghosttyView, value: Bool?) in
        // Unknown while the app is away: what waits stays as it is.
        if let value { view.setHoldsLines(value) }
      }

      AsyncFunction("hostSentKey") { (view: ExpoLibghosttyView, enter: Bool) in
        view.hostSentKey(enter: enter)
      }.runOnQueue(.main)

      AsyncFunction("scrollToEnd") { (view: ExpoLibghosttyView) in
        view.scrollToEnd()
      }.runOnQueue(.main)

      Prop("allowTerminalReplies") { (view: ExpoLibghosttyView, allowed: Bool?) in
        view.allowTerminalReplies = allowed ?? false
      }

      AsyncFunction("parserGrid") { (view: ExpoLibghosttyView) in
        view.parserGrid()
      }.runOnQueue(.main)

      AsyncFunction("blurObservedInput") { (view: ExpoLibghosttyView) in
        view.blurObservedInput()
      }.runOnQueue(.main)

      AsyncFunction("focusObservedInput") { (view: ExpoLibghosttyView) in
        view.focusObservedInput()
      }.runOnQueue(.main)

      // Base font size in points (default 14). Changing it after mount
      // rebuilds the surface and resets the grid.
      Prop("fontSize") { (view: ExpoLibghosttyView, size: Float?) in
        view.fontSize = size
      }

      // Theme colors (ghostty config syntax); nil clears to the defaults.
      // App-wide on iOS: applied through the shared controller's config.
      Prop("theme") { (view: ExpoLibghosttyView, theme: TerminalThemeRecord?) in
        view.applyTheme(theme)
      }

      // Write base64-encoded PTY output to the terminal grid.
      AsyncFunction("write") { (view: ExpoLibghosttyView, base64: String, promise: Promise) in
        guard let data = Data(base64Encoded: base64) else {
          promise.reject(InvalidBase64Exception())
          return
        }
        view.write(data) { promise.resolve() }
      }.runOnQueue(.main)

      // Write UTF-8 PTY output to the terminal grid.
      AsyncFunction("writeText") { (view: ExpoLibghosttyView, text: String) in
        view.write(text)
      }.runOnQueue(.main)

      // PTY exited.
      AsyncFunction("finish") { (view: ExpoLibghosttyView, exitCode: UInt32) in
        view.finish(exitCode: exitCode)
      }.runOnQueue(.main)
    }
  }
}

internal final class InvalidBase64Exception: Exception {
  override var reason: String {
    "expected base64-encoded terminal output"
  }
}

internal struct TerminalModifiersRecord: Record {
  @Field var ctrl = false
  @Field var alt = false
}

internal struct TerminalThemeRecord: Record {
  @Field var background: String?
  @Field var foreground: String?
  @Field var cursorColor: String?
  @Field var selectionBackground: String?
  @Field var selectionForeground: String?

  /// Palette overrides by index (0-255) on top of ghostty's default palette.
  @Field var palette: [String?]?
}
