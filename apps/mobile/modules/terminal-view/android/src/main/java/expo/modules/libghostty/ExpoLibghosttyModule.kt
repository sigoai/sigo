package expo.modules.libghostty

import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class ExpoLibghosttyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ExpoLibghostty")

    View(ExpoLibghosttyView::class) {
      Events("onInput", "onResize", "onTextSelection", "onTerminalModes", "onModifiersUsed")

      Prop("readOnly") { view: ExpoLibghosttyView, value: Boolean? ->
        view.setReadOnly(value ?: false)
      }

      Prop("modifiers") { view: ExpoLibghosttyView, modifiers: TerminalModifiersRecord? ->
        view.setModifiers(modifiers)
      }

      Prop("allowTerminalReplies") { view: ExpoLibghosttyView, allowed: Boolean? ->
        view.setAllowTerminalReplies(allowed ?: false)
      }

      AsyncFunction("readObserverSnapshot") { view: ExpoLibghosttyView ->
        view.readObserverSnapshot()
      }

      AsyncFunction("blurObservedInput") { view: ExpoLibghosttyView ->
        view.blurObservedInput()
      }

      AsyncFunction("focusObservedInput") { view: ExpoLibghosttyView ->
        view.focusObservedInput()
      }

      AsyncFunction("viewportText") { view: ExpoLibghosttyView ->
        view.viewportText()
      }

      // Base font size in dp (default 14); applied live, the grid reflows.
      Prop("fontSize") { view: ExpoLibghosttyView, size: Float ->
        view.setFontSize(size)
      }

      // Theme colors (ghostty config syntax); null clears to the defaults.
      Prop("theme") { view: ExpoLibghosttyView, theme: TerminalThemeRecord? ->
        view.setTheme(theme)
      }

      // Write base64-encoded PTY output to the terminal grid.
      AsyncFunction("write") { view: ExpoLibghosttyView, base64: String ->
        val data = try {
          Base64.decode(base64, Base64.DEFAULT)
        } catch (e: IllegalArgumentException) {
          throw InvalidBase64Exception(e)
        }
        view.write(data)
      }

      // Write UTF-8 PTY output to the terminal grid.
      AsyncFunction("writeText") { view: ExpoLibghosttyView, text: String ->
        view.write(text.toByteArray(Charsets.UTF_8))
      }

      // PTY exited.
      AsyncFunction("finish") { view: ExpoLibghosttyView, exitCode: Int ->
        view.finish(exitCode)
      }

      OnViewDestroys { view: ExpoLibghosttyView ->
        view.destroy()
      }
    }
  }
}

internal class InvalidBase64Exception(cause: Throwable) :
  CodedException("expected base64-encoded terminal output", cause)

internal class TerminalModifiersRecord : Record {
  @Field val ctrl: Boolean = false
  @Field val alt: Boolean = false
}

internal class TerminalThemeRecord : Record {
  @Field val background: String? = null
  @Field val foreground: String? = null
  @Field val cursorColor: String? = null
  @Field val selectionBackground: String? = null
  @Field val selectionForeground: String? = null

  /** Palette overrides by index (0-255) on top of ghostty's default palette. */
  @Field val palette: List<String?>? = null
}
