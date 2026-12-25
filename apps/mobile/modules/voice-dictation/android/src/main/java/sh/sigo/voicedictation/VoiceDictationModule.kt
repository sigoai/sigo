package sh.sigo.voicedictation

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Dictation into a draft (terminal message box, Bot chat). Recognition stays on the device: without an on-device
 * recognizer (Android 11 and older, or no language pack) the module reports itself as unavailable. The system
 * recognizer ends after every pause, so a recording listens again until the caller stops it.
 */
class VoiceDictationModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var settled = ""
  private var latest = ""
  private var stopping: Promise? = null

  private val context: Context?
    get() = appContext.reactContext?.applicationContext

  private val text: String
    get() = listOf(settled, latest).filter { it.isNotEmpty() }.joinToString(" ")

  private fun available(): Boolean {
    val context = context ?: return false
    return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
  }

  override fun definition() = ModuleDefinition {
    Name("SigoVoiceDictation")
    Events("onPartial", "onDownload")

    Function("isAvailable") { available() }

    AsyncFunction("startDictation") { promise: Promise ->
      val permissions = appContext.permissions
      if (permissions == null) {
        promise.reject("ERR_DICTATION_PERMISSION", "The microphone is not allowed.", null)
        return@AsyncFunction
      }
      permissions.askForPermissions(
        { result ->
          main.post {
            if (result[Manifest.permission.RECORD_AUDIO]?.status != PermissionsStatus.GRANTED) {
              promise.reject("ERR_DICTATION_PERMISSION", "The microphone is not allowed.", null)
            } else if (start()) {
              promise.resolve(null)
            } else {
              promise.reject("ERR_DICTATION_START", "Could not start recording.", null)
            }
          }
        },
        Manifest.permission.RECORD_AUDIO,
      )
    }

    AsyncFunction("stopDictation") { promise: Promise ->
      val active = recognizer
      if (active == null) {
        promise.resolve(text)
      } else {
        stopping = promise
        active.stopListening()
        // The recognizer normally delivers its final result at once; never keep the caller waiting on it.
        main.postDelayed({ if (stopping === promise) settleStop() }, 1500)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelDictation") {
      stopping?.resolve("")
      stopping = null
      finish()
    }.runOnQueue(Queues.MAIN)

    OnDestroy { main.post { finish() } }
  }

  private fun start(): Boolean {
    finish()
    val context = context ?: return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !available()) return false
    settled = ""
    latest = ""
    val next = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
    next.setRecognitionListener(Listener(next))
    recognizer = next
    listen(next)
    return true
  }

  private fun listen(active: SpeechRecognizer) {
    active.startListening(
      Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true),
    )
  }

  private fun settleStop() {
    val waiting = stopping
    stopping = null
    finish()
    waiting?.resolve(text)
  }

  private fun finish() {
    recognizer?.destroy()
    recognizer = null
  }

  private inner class Listener(private val source: SpeechRecognizer) : RecognitionListener {
    private fun best(results: Bundle?): String =
      results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

    override fun onPartialResults(partialResults: Bundle?) {
      if (recognizer !== source) return
      latest = best(partialResults)
      sendEvent("onPartial", mapOf("text" to text))
    }

    override fun onResults(results: Bundle?) {
      if (recognizer !== source) return
      latest = best(results)
      settled = text
      latest = ""
      sendEvent("onPartial", mapOf("text" to text))
      if (stopping != null) settleStop() else listen(source)
    }

    override fun onError(error: Int) {
      if (recognizer !== source) return
      settled = text
      latest = ""
      val silence = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
      if (stopping == null && silence) listen(source) else settleStop()
    }

    override fun onReadyForSpeech(params: Bundle?) = Unit
    override fun onBeginningOfSpeech() = Unit
    override fun onRmsChanged(rmsdB: Float) = Unit
    override fun onBufferReceived(buffer: ByteArray?) = Unit
    override fun onEndOfSpeech() = Unit
    override fun onEvent(eventType: Int, params: Bundle?) = Unit
  }
}
