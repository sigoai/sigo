package expo.modules.libghostty

import android.content.Context
import android.util.Base64
import android.view.KeyEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

// Ghostty-backed terminal view. The JS side owns transport and session
// lifecycle; this view only renders bytes pushed via `write` and reports
// user input / grid resizes back through events.
class ExpoLibghosttyView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext) {
  // React Native lays this view out without measuring its child; without this the terminal has no size.
  override val shouldUseAndroidLayout = true

  private val onInput by EventDispatcher<Map<String, Any>>()
  private val onResize by EventDispatcher<Map<String, Any>>()
  private val onTerminalModes by EventDispatcher<Map<String, Any>>()
  private val onModifiersUsed by EventDispatcher<Map<String, Any>>()

  private val terminal = GhosttyTerminalView(context).also { view ->
    view.onInputBytes = { bytes ->
      onInput(
        mapOf(
          "data" to Base64.encodeToString(bytes, Base64.NO_WRAP),
          "text" to String(bytes, Charsets.UTF_8)
        )
      )
    }
    view.onGridResize = { cols, rows, cellWidth, cellHeight ->
      val density = resources.displayMetrics.density
      onResize(mapOf("cols" to cols, "rows" to rows, "cellWidth" to cellWidth / density,
        "cellHeight" to cellHeight / density, "pixel" to 1f / density))
    }
    view.onInputModes = { modes ->
      onTerminalModes(
        mapOf(
          "alternateScreen" to ((modes and 1) != 0),
          "bracketedPaste" to ((modes and 2) != 0),
          "applicationCursorKeys" to ((modes and 4) != 0),
          "kittyKeyboardFlags" to ((modes shr 8) and 0xff)
        )
      )
    }
  }

  init {
    terminal.onModifiersUsed = { onModifiersUsed(emptyMap()) }
    addView(terminal, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  /** Ctrl and Alt locked on Sigo's key bar; the next key typed here carries them. */
  internal fun setModifiers(modifiers: TerminalModifiersRecord?) {
    terminal.lockedMeta =
      (if (modifiers?.ctrl == true) KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON else 0) or
      (if (modifiers?.alt == true) KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON else 0)
  }

  fun setReadOnly(value: Boolean) {
    terminal.readOnly = value
    terminal.isFocusable = !value
  }

  fun setAllowTerminalReplies(allowed: Boolean) {
    terminal.allowTerminalReplies = allowed
  }

  fun readObserverSnapshot(): String? = terminal.readObserverSnapshot()

  fun focusObservedInput(): Boolean = terminal.focusObservedInput()

  fun blurObservedInput() = terminal.blurObservedInput()

  fun viewportText(): String = terminal.viewportText()

  /** Base font size in dp; applied live (the grid reflows in place). */
  fun setFontSize(dp: Float) = terminal.setFontSize(dp)

  /** Apply theme colors; a null record clears back to the defaults. */
  internal fun setTheme(theme: TerminalThemeRecord?) = terminal.setTheme(
    foreground = theme?.foreground,
    background = theme?.background,
    cursorColor = theme?.cursorColor,
    selectionBackground = theme?.selectionBackground,
    selectionForeground = theme?.selectionForeground,
    palette = theme?.palette?.toTypedArray()
  )

  /** Feed PTY output (terminal.output on the wire) into the grid. */
  fun write(data: ByteArray): String? =
    terminal.write(data)?.let { Base64.encodeToString(it, Base64.NO_WRAP) }

  /** Mark the underlying PTY as exited (terminal.exit on the wire). */
  fun finish(exitCode: Int) = terminal.finish(exitCode)

  internal fun destroy() = terminal.destroy()
}
