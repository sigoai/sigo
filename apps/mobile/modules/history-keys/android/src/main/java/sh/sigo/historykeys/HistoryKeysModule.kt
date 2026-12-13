package sh.sigo.historykeys

import android.content.Context
import android.view.KeyEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * Hardware keyboard Up/Down for the terminal message box history (SIGO-716). Key events travel down the view tree
 * to the focused text field, so this wrapper sees them first; while `enabled` (empty box, or a recalled send left
 * unchanged) it consumes Up/Down from a physical keyboard instead of letting the field move its caret.
 */
class HistoryKeysModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SigoHistoryKeys")
    View(HistoryKeysView::class) {
      Events("onHistoryKey")
      Prop("enabled") { view: HistoryKeysView, enabled: Boolean ->
        view.historyKeysEnabled = enabled
      }
    }
  }
}

class HistoryKeysView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var historyKeysEnabled = false
  private val onHistoryKey by EventDispatcher()

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val direction = when (event.keyCode) {
      KeyEvent.KEYCODE_DPAD_UP -> "previous"
      KeyEvent.KEYCODE_DPAD_DOWN -> "next"
      else -> null
    }
    val physical = event.device?.isVirtual == false
    if (!historyKeysEnabled || direction == null || !physical || !event.hasNoModifiers()) {
      return super.dispatchKeyEvent(event)
    }
    if (event.action == KeyEvent.ACTION_DOWN) onHistoryKey(mapOf("direction" to direction))
    return true
  }
}
