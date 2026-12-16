import ExpoModulesCore
import UIKit
import WebKit

public class ExplainerReaderModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SigoExplainerReader")
    View(ExplainerReaderView.self) {
      Events("onUnavailable", "onReaderEvent")
      Prop("document") { (view: ExplainerReaderView, document: String) in view.load(document) }
      Prop("command") { (view: ExplainerReaderView, command: String?) in view.command(command) }
      Prop("find") { (view: ExplainerReaderView, term: String) in view.find(term) }
    }
  }
}

final class ExplainerReaderView: ExpoView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
  let onUnavailable = EventDispatcher()
  let onReaderEvent = EventDispatcher()
  private let webView: WKWebView
  private var document = ""
  private var policyInstalled = false
  private var readerReady = false
  private var navigation: WKNavigation?
  private var latestCommand: String?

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
    let handler = ReaderMessageHandler(self)
    configuration.userContentController.add(handler, name: "sigoExternalLink")
    configuration.userContentController.add(handler, name: "sigoReaderEvent")
    // WebKit content-rule filters do not support alternation.
    WKContentRuleListStore.default().compileContentRuleList(
      forIdentifier: "sigo-explainer-offline-v2",
      encodedContentRuleList: #"""
        [
          {"trigger":{"url-filter":"^https?:"},"action":{"type":"block"}},
          {"trigger":{"url-filter":"^wss?:"},"action":{"type":"block"}},
          {"trigger":{"url-filter":"^file:"},"action":{"type":"block"}},
          {"trigger":{"url-filter":"^ftp:"},"action":{"type":"block"}}
        ]
        """#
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
    readerReady = false
    navigation = webView.loadHTMLString(document, baseURL: nil)
  }

  func command(_ command: String?) {
    latestCommand = command
    deliverCommand()
  }

  private func deliverCommand() {
    guard readerReady, let command = latestCommand, command.utf8.count <= 300_000,
      let data = try? JSONEncoder().encode(command),
      let argument = String(data: data, encoding: .utf8)
    else { return }
    webView.evaluateJavaScript("window.sigoReaderCommand?.(\(argument))")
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

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard self.navigation === navigation else { return }
    readerReady = true
    deliverCommand()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    onUnavailable([:])
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, let text = message.body as? String else { return }
    if message.name == "sigoReaderEvent" {
      if text.utf8.count <= 4_194_304 { onReaderEvent(["data": text]) }
      return
    }
    guard message.name == "sigoExternalLink", text.utf8.count <= 4096,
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
