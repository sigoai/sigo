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

class ExplainerReaderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SigoExplainerReader")
    View(ExplainerReaderView::class) {
      Events("onUnavailable")
      Prop("document") { view: ExplainerReaderView, document: String -> view.load(document) }
      Prop("find") { view: ExplainerReaderView, term: String -> view.find(term) }
      OnViewDestroys { view: ExplainerReaderView -> view.destroy() }
    }
  }
}

@SuppressLint("SetJavaScriptEnabled")
class ExplainerReaderView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onUnavailable by EventDispatcher()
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
        }
        return true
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
    webView?.loadDataWithBaseURL("about:blank", next, "text/html", "utf-8", null)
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
