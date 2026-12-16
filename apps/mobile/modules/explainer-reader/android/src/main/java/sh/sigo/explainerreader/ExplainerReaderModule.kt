package sh.sigo.explainerreader

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

class ExplainerReaderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SigoExplainerReader")
    View(ExplainerReaderView::class) {
      Events("onUnavailable", "onReaderEvent")
      Prop("document") { view: ExplainerReaderView, document: String -> view.load(document) }
      Prop("command") { view: ExplainerReaderView, command: String? -> view.command(command) }
      Prop("find") { view: ExplainerReaderView, term: String -> view.find(term) }
      OnViewDestroys { view: ExplainerReaderView -> view.destroy() }
    }
  }
}

@SuppressLint("SetJavaScriptEnabled")
class ExplainerReaderView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onUnavailable by EventDispatcher()
  private val onReaderEvent by EventDispatcher()
  private var documentRevision = 0
  private var readerReady = false
  private var latestCommand: String? = null
  private var document = ""
  private var webView: WebView? = WebView(context).apply {
    settings.javaScriptEnabled = true
    settings.blockNetworkLoads = true
    settings.allowFileAccess = false
    settings.allowContentAccess = false
    settings.domStorageEnabled = false
    settings.javaScriptCanOpenWindowsAutomatically = false
    settings.setSupportMultipleWindows(false)
    webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val destination = request.url.toString().substringBefore('#')
        if (destination == "about:blank" || destination == "about:srcdoc") return false
        if (request.isForMainFrame && destination == "sigo-explainer:external") {
          request.url.fragment?.takeIf { it.length <= 4096 }?.let(::openExternalLink)
        } else if (request.isForMainFrame && destination == "sigo-explainer:event") {
          readEvents(view)
        }
        return true
      }

      override fun onPageFinished(view: WebView, url: String?) {
        if (webView !== view || url != "about:blank") return
        readerReady = true
        deliverCommand()
      }

      override fun onRenderProcessGone(view: WebView, details: RenderProcessGoneDetail): Boolean {
        if (webView === view) {
          destroyWebView(view)
          onUnavailable(emptyMap<String, Any>())
        }
        return true
      }
    }
  }

  init {
    addView(webView)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    webView?.layout(0, 0, right - left, bottom - top)
  }

  fun load(next: String) {
    if (document == next) return
    document = next
    documentRevision++
    readerReady = false
    webView?.loadDataWithBaseURL("about:blank", next, "text/html", "utf-8", null)
  }

  fun command(command: String?) {
    latestCommand = command
    deliverCommand()
  }

  private fun deliverCommand() {
    val command = latestCommand ?: return
    if (!readerReady || command.length > 300_000) return
    webView?.evaluateJavascript("window.sigoReaderCommand?.(${JSONObject.quote(command)})", null)
  }

  private fun readEvents(view: WebView) {
    val revision = documentRevision
    view.evaluateJavascript("window.sigoTakeReaderEvents?.()") { result ->
      if (webView !== view || documentRevision != revision || result == null || result.length > 4_194_304) {
        return@evaluateJavascript
      }
      val messages = try {
        JSONArray(result)
      } catch (_: JSONException) {
        return@evaluateJavascript
      }
      for (index in 0 until messages.length()) {
        val message = messages.optString(index)
        if (message.isNotEmpty()) onReaderEvent(mapOf("data" to message))
      }
    }
  }

  fun find(term: String) {
    if (term.isEmpty()) webView?.clearMatches() else webView?.findAllAsync(term)
  }

  fun destroy() {
    val view = webView ?: return
    view.stopLoading()
    destroyWebView(view)
  }

  private fun destroyWebView(view: WebView) {
    webView = null
    removeView(view)
    view.destroy()
  }

  private fun openExternalLink(text: String) {
    val url = Uri.parse(text)
    if (url.scheme !in setOf("http", "https") || url.host.isNullOrEmpty()) return
    val browser = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
    browser.data = url
    browser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      context.startActivity(browser)
    } catch (_: android.content.ActivityNotFoundException) {
      onUnavailable(emptyMap<String, Any>())
    }
  }
}
