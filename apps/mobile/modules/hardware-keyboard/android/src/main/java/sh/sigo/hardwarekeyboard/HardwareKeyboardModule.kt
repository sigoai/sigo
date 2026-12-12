package sh.sigo.hardwarekeyboard

import android.content.ComponentCallbacks
import android.content.Context
import android.content.res.Configuration
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Whether a hardware keyboard is attached (SIGO-719). The terminal page switches a pane to Direct typing while one
 * is attached and back when it detaches (decisions 0128 section 3, 0129 section 5). Android reports it in the
 * configuration: a keyboard type other than KEYBOARD_NOKEYS that is not hidden (unplugged or slid away). The main
 * activity handles `keyboard|keyboardHidden` configuration changes itself, so the change arrives here instead of
 * recreating the activity.
 */
class HardwareKeyboardModule : Module() {
  private var reported: Boolean? = null

  private val callbacks = object : ComponentCallbacks {
    override fun onConfigurationChanged(configuration: Configuration) {
      report(connected(configuration))
    }

    override fun onLowMemory() = Unit
  }

  private val context: Context?
    get() = appContext.reactContext?.applicationContext

  private fun connected(configuration: Configuration?): Boolean =
    configuration != null &&
      configuration.keyboard != Configuration.KEYBOARD_NOKEYS &&
      configuration.hardKeyboardHidden != Configuration.HARDKEYBOARDHIDDEN_YES

  private fun currentConfiguration(): Configuration? =
    (appContext.currentActivity ?: context)?.resources?.configuration

  private fun report(connected: Boolean) {
    if (reported == connected) return
    reported = connected
    sendEvent("onChange", mapOf("connected" to connected))
  }

  override fun definition() = ModuleDefinition {
    Name("SigoHardwareKeyboard")
    Events("onChange")

    Function("isConnected") {
      connected(currentConfiguration())
    }

    OnStartObserving {
      reported = connected(currentConfiguration())
      context?.registerComponentCallbacks(callbacks)
    }

    OnStopObserving {
      context?.unregisterComponentCallbacks(callbacks)
      reported = null
    }
  }
}
