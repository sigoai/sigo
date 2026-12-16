import ExpoModulesCore
import UIKit
import WebKit

public class ExplainerReaderModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SigoExplainerReader")
    View(ExplainerReaderView.self) {
      Events("onUnavailable")
      Prop("document") { (view: ExplainerReaderView, document: String) in view.load(document) }
      Prop("find") { (view: ExplainerReaderView, term: String) in view.find(term) }
    }
  }
}

final class ExplainerReaderView: ExpoView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
  let onUnavailable = EventDispatcher()
  private let webView: WKWebView
  private var document = ""
  private var policyInstalled = false

  required init(appContext: AppContext? = nil) {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    webView = WKWebView(frame: .zero, configuration: configuration)
    super.init(appContext: appContext)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.isOpaque = false
    webView.backgroundColor = .clear
    addSubview(webView)
    configuration.userContentController.add(ReaderMessageHandler(self), name: "sigoExternalLink")
    WKContentRuleListStore.default().compileContentRuleList(
      forIdentifier: "sigo-explainer-offline-v1",
      encodedContentRuleList: #"[{"trigger":{"url-filter":"^(https?|wss?|file|ftp):"},"action":{"type":"block"}}]"#
    ) { [weak self] rules, _ in
      DispatchQueue.main.async {
        guard let self else { return }
        guard let rules else {
          self.onUnavailable([:])
          return
        }
        self.webView.configuration.userContentController.add(rules)
        self.policyInstalled = true
        self.loadDocument()
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    webView.frame = bounds
  }

  func load(_ next: String) {
    guard document != next else { return }
    document = next
    loadDocument()
  }

  private func loadDocument() {
    guard policyInstalled, !document.isEmpty else { return }
    webView.loadHTMLString(document, baseURL: nil)
  }

  func find(_ term: String) {
    guard !term.isEmpty else { return }
    let config = WKFindConfiguration()
    config.wraps = true
    webView.find(term, configuration: config) { _ in }
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let url = action.request.url?.absoluteString.split(separator: "#").first
    let local = url == "about:blank" || url == "about:srcdoc"
    decisionHandler(local && action.targetFrame != nil ? .allow : .cancel)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    onUnavailable([:])
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, message.name == "sigoExternalLink",
      let text = message.body as? String, text.utf8.count <= 4096,
      let url = URL(string: text), let scheme = url.scheme?.lowercased(),
      scheme == "https" || scheme == "http", url.host != nil
    else { return }
    UIApplication.shared.open(url, options: [:], completionHandler: nil)
  }
}

private final class ReaderMessageHandler: NSObject, WKScriptMessageHandler {
  private weak var reader: ExplainerReaderView?
  init(_ reader: ExplainerReaderView) { self.reader = reader }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    reader?.userContentController(controller, didReceive: message)
  }
}
